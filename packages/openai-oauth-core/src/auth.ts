import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { promises as fs } from "node:fs"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import type { FetchFunction } from "@ai-sdk/provider-utils"

const DEFAULT_CLIENT_ID =
	process.env.CHATGPT_LOCAL_CLIENT_ID ?? "app_EMoamEEZ73f0CkXaXp7hrann"
const DEFAULT_ISSUER =
	process.env.CHATGPT_LOCAL_ISSUER ?? "https://auth.openai.com"
const AUTH_FILENAME = "auth.json"
const CODEX_KEYCHAIN_SERVICE = "Codex Auth"
const REFRESH_EXPIRY_MARGIN_MS = 5 * 60 * 1000
const REFRESH_INTERVAL_MS = 55 * 60 * 1000
const execFileAsync = promisify(execFile)

type StoredTokens = {
	id_token?: string
	access_token?: string
	refresh_token?: string
	account_id?: string
}

type AuthFile = {
	auth_mode?: string
	tokens?: StoredTokens
	last_refresh?: string
}

export type EffectiveAuth = {
	accessToken: string
	accountId: string
	idToken?: string
	refreshToken?: string
	sourcePath?: string
	sourceType: "file" | "keychain"
	lastRefresh?: string
}

export type AuthLoaderOptions = {
	clientId?: string
	issuer?: string
	tokenUrl?: string
	authFilePath?: string
	fetch: FetchFunction
	ensureFresh?: boolean
	now?: () => Date
	platform?: NodeJS.Platform
	codexHome?: string
	runCommand?: (
		file: string,
		args: string[],
	) => Promise<{ stdout: string; stderr: string }>
}

type AuthReadResult = {
	path?: string
	data?: AuthFile
	sourceType?: "file" | "keychain"
	keychainAccount?: string
}

type RefreshOutcome = {
	accessToken: string
	idToken?: string
	refreshToken?: string
	accountId?: string
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value)

const defaultRunCommand = async (
	file: string,
	args: string[],
): Promise<{ stdout: string; stderr: string }> => {
	const { stdout, stderr } = await execFileAsync(file, args, {
		encoding: "utf-8",
		timeout: 5_000,
	})
	return { stdout: String(stdout), stderr: String(stderr) }
}

const parseIsoDate = (value: string | undefined): Date | undefined => {
	if (typeof value !== "string" || !value) {
		return undefined
	}
	const date = new Date(value)
	return Number.isNaN(date.getTime()) ? undefined : date
}

const decodeBase64Url = (value: string): string | undefined => {
	try {
		const padded = value + "=".repeat(((-value.length % 4) + 4) % 4)
		const buffer = Buffer.from(padded, "base64url")
		return buffer.toString("utf-8")
	} catch {
		return undefined
	}
}

export const parseJwtClaims = (
	token: string | undefined,
): Record<string, unknown> | undefined => {
	if (typeof token !== "string" || !token.includes(".")) {
		return undefined
	}
	const parts = token.split(".")
	if (parts.length !== 3 || parts[1] === undefined) {
		return undefined
	}
	const payload = decodeBase64Url(parts[1])
	if (typeof payload !== "string") {
		return undefined
	}
	try {
		const parsed = JSON.parse(payload)
		return isRecord(parsed) ? parsed : undefined
	} catch {
		return undefined
	}
}

export const deriveAccountId = (
	idToken: string | undefined,
): string | undefined => {
	const claims = parseJwtClaims(idToken)
	if (!claims) {
		return undefined
	}
	const authClaim = claims["https://api.openai.com/auth"]
	if (isRecord(authClaim)) {
		const accountId = authClaim.chatgpt_account_id
		if (typeof accountId === "string" && accountId.length > 0) {
			return accountId
		}
	}
	return undefined
}

const shouldRefreshAccessToken = (
	accessToken: string | undefined,
	lastRefresh: string | undefined,
	now: Date,
): boolean => {
	if (typeof accessToken !== "string" || accessToken.length === 0) {
		return true
	}

	const claims = parseJwtClaims(accessToken)
	const exp = claims && typeof claims.exp === "number" ? claims.exp : undefined
	if (typeof exp === "number") {
		const expiryMs = exp * 1000
		if (expiryMs <= now.getTime() + REFRESH_EXPIRY_MARGIN_MS) {
			return true
		}
	}

	const refreshedAt = parseIsoDate(lastRefresh)
	if (refreshedAt) {
		return refreshedAt.getTime() <= now.getTime() - REFRESH_INTERVAL_MS
	}
	return false
}

const isAccessTokenExpired = (
	accessToken: string | undefined,
	now: Date,
): boolean => {
	if (typeof accessToken !== "string" || accessToken.length === 0) {
		return true
	}

	const claims = parseJwtClaims(accessToken)
	const exp = claims && typeof claims.exp === "number" ? claims.exp : undefined
	return (
		typeof exp === "number" &&
		exp * 1000 <= now.getTime() + REFRESH_EXPIRY_MARGIN_MS
	)
}

export const shouldRefreshEffectiveAuth = (
	auth: Pick<EffectiveAuth, "accessToken" | "lastRefresh">,
	now: Date,
): boolean => shouldRefreshAccessToken(auth.accessToken, auth.lastRefresh, now)

const uniquePaths = (paths: string[]): string[] => {
	const seen = new Set<string>()
	const result: string[] = []

	for (const candidate of paths) {
		if (!seen.has(candidate)) {
			seen.add(candidate)
			result.push(candidate)
		}
	}

	return result
}

const resolveHomePath = (value: string): string => {
	if (value === "~") {
		return os.homedir()
	}
	if (value.startsWith("~/")) {
		return path.join(os.homedir(), value.slice(2))
	}
	return value
}

const resolveCodexHomePath = async (codexHome?: string): Promise<string> => {
	const configured = codexHome ?? process.env.CODEX_HOME
	const home = configured
		? resolveHomePath(configured)
		: path.join(os.homedir(), ".codex")

	try {
		return await fs.realpath(home)
	} catch {
		return home
	}
}

const computeCodexKeychainAccount = (codexHome: string): string => {
	const hash = createHash("sha256").update(codexHome).digest("hex")
	return `cli|${hash.slice(0, 16)}`
}

export const resolveAuthFileCandidates = (authFilePath?: string): string[] => {
	if (typeof authFilePath === "string" && authFilePath.length > 0) {
		return [authFilePath]
	}

	const envHome = process.env.CHATGPT_LOCAL_HOME
	const codexHome = process.env.CODEX_HOME

	return uniquePaths(
		[
			authFilePath,
			envHome ? path.join(envHome, AUTH_FILENAME) : undefined,
			codexHome ? path.join(codexHome, AUTH_FILENAME) : undefined,
			path.join(os.homedir(), ".chatgpt-local", AUTH_FILENAME),
			path.join(os.homedir(), ".codex", AUTH_FILENAME),
		].filter(
			(value): value is string => typeof value === "string" && value.length > 0,
		),
	)
}

const resolveWritePath = (preferred: string | undefined): string => {
	if (preferred) {
		return preferred
	}

	const envHome = process.env.CHATGPT_LOCAL_HOME ?? process.env.CODEX_HOME
	if (envHome) {
		return path.join(envHome, AUTH_FILENAME)
	}

	return path.join(os.homedir(), ".chatgpt-local", AUTH_FILENAME)
}

const toAuthFile = (input: Record<string, unknown>): AuthFile => {
	const auth: AuthFile = {}
	const tokensValue = input.tokens

	if (typeof input.auth_mode === "string" && input.auth_mode) {
		auth.auth_mode = input.auth_mode
	}

	if (isRecord(tokensValue) && Object.keys(tokensValue).length > 0) {
		auth.tokens = {
			id_token:
				typeof tokensValue.id_token === "string"
					? tokensValue.id_token
					: undefined,
			access_token:
				typeof tokensValue.access_token === "string"
					? tokensValue.access_token
					: undefined,
			refresh_token:
				typeof tokensValue.refresh_token === "string"
					? tokensValue.refresh_token
					: undefined,
			account_id:
				typeof tokensValue.account_id === "string"
					? tokensValue.account_id
					: undefined,
		}
	}

	if (typeof input.last_refresh === "string" && input.last_refresh) {
		auth.last_refresh = input.last_refresh
	}

	return auth
}

const readCodexKeychainAuth = async (options: {
	codexHome?: string
	platform?: NodeJS.Platform
	runCommand?: (
		file: string,
		args: string[],
	) => Promise<{ stdout: string; stderr: string }>
}): Promise<AuthReadResult> => {
	if ((options.platform ?? process.platform) !== "darwin") {
		return {}
	}

	const codexHome = await resolveCodexHomePath(options.codexHome)
	const account = computeCodexKeychainAccount(codexHome)
	const runCommand = options.runCommand ?? defaultRunCommand

	try {
		const { stdout } = await runCommand("security", [
			"find-generic-password",
			"-s",
			CODEX_KEYCHAIN_SERVICE,
			"-a",
			account,
			"-w",
		])
		const parsed = JSON.parse(stdout.trim())
		if (isRecord(parsed)) {
			return {
				path: `macOS Keychain:${CODEX_KEYCHAIN_SERVICE}:${account}`,
				data: toAuthFile(parsed),
				sourceType: "keychain",
				keychainAccount: account,
			}
		}
	} catch {}

	return {}
}

const readAuthFile = async (candidates: string[]): Promise<AuthReadResult> => {
	for (const candidate of candidates) {
		try {
			const content = await fs.readFile(candidate, "utf-8")
			const parsed = JSON.parse(content)
			if (isRecord(parsed)) {
				return { path: candidate, data: toAuthFile(parsed), sourceType: "file" }
			}
		} catch {}
	}

	return {}
}

const readAuth = async (
	options: Pick<
		AuthLoaderOptions,
		"authFilePath" | "codexHome" | "platform" | "runCommand"
	>,
): Promise<AuthReadResult> => {
	if (
		typeof options.authFilePath === "string" &&
		options.authFilePath.length > 0
	) {
		return readAuthFile(resolveAuthFileCandidates(options.authFilePath))
	}

	const keychain = await readCodexKeychainAuth(options)
	if (keychain.data) {
		return keychain
	}

	return readAuthFile(resolveAuthFileCandidates(undefined))
}

export const hasCodexOAuthCredentials = async (
	options: Omit<AuthLoaderOptions, "fetch" | "ensureFresh" | "now"> = {},
): Promise<boolean> => {
	const readResult = await readAuth(options)
	const tokens = normalizeTokens(readResult.data?.tokens)
	return (
		typeof tokens.access_token === "string" &&
		tokens.access_token.length > 0 &&
		typeof (tokens.account_id ?? deriveAccountId(tokens.id_token)) === "string"
	)
}

const ensureDirectory = async (filePath: string): Promise<void> => {
	await fs.mkdir(path.dirname(filePath), { recursive: true })
}

const writeAuthFile = async (
	filePath: string,
	data: AuthFile,
): Promise<void> => {
	await ensureDirectory(filePath)
	await fs.writeFile(filePath, JSON.stringify(data, null, 2), {
		encoding: "utf-8",
		mode: 0o600,
	})
	await fs.chmod(filePath, 0o600)
}

const writeCodexKeychainAuth = async (
	account: string,
	data: AuthFile,
	runCommand: (
		file: string,
		args: string[],
	) => Promise<{ stdout: string; stderr: string }>,
): Promise<void> => {
	await runCommand("security", [
		"add-generic-password",
		"-U",
		"-s",
		CODEX_KEYCHAIN_SERVICE,
		"-a",
		account,
		"-w",
		JSON.stringify(data),
	])
}

const refreshChatGptTokens = async (
	refreshToken: string,
	clientId: string,
	issuer: string,
	tokenUrl: string | undefined,
	fetchFn: FetchFunction,
): Promise<RefreshOutcome | undefined> => {
	const resolvedTokenUrl =
		tokenUrl ?? `${issuer.replace(/\/$/, "")}/oauth/token`
	const response = await fetchFn(resolvedTokenUrl, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			grant_type: "refresh_token",
			refresh_token: refreshToken,
			client_id: clientId,
			scope: "openid profile email offline_access",
		}),
	})

	if (!response.ok) {
		return undefined
	}

	const payload = await response.json()
	if (!isRecord(payload)) {
		return undefined
	}

	const refreshedAccessToken =
		typeof payload.access_token === "string" ? payload.access_token : undefined
	if (!refreshedAccessToken) {
		return undefined
	}

	const refreshedIdToken =
		typeof payload.id_token === "string" ? payload.id_token : undefined
	const refreshedRefreshToken =
		typeof payload.refresh_token === "string"
			? payload.refresh_token
			: refreshToken

	return {
		accessToken: refreshedAccessToken,
		idToken: refreshedIdToken,
		refreshToken: refreshedRefreshToken,
		accountId: deriveAccountId(refreshedIdToken),
	}
}

const normalizeTokens = (tokens: StoredTokens | undefined): StoredTokens => {
	const maybeString = (value: unknown): string | undefined =>
		typeof value === "string" && value.length > 0 ? value : undefined

	return {
		id_token: maybeString(tokens?.id_token),
		access_token: maybeString(tokens?.access_token),
		refresh_token: maybeString(tokens?.refresh_token),
		account_id: maybeString(tokens?.account_id),
	}
}

export const loadAuthTokens = async (
	options: AuthLoaderOptions,
): Promise<EffectiveAuth> => {
	const {
		clientId = DEFAULT_CLIENT_ID,
		issuer = DEFAULT_ISSUER,
		tokenUrl,
		authFilePath,
		fetch,
		ensureFresh = true,
		now = () => new Date(),
		platform,
		codexHome,
		runCommand,
	} = options

	if (typeof fetch !== "function") {
		throw new Error(
			"A fetch implementation is required to refresh ChatGPT tokens.",
		)
	}

	const readResult = await readAuth({
		authFilePath,
		codexHome,
		platform,
		runCommand,
	})
	const authData = readResult.data ?? {}
	const tokens = normalizeTokens(authData.tokens)

	let accessToken = tokens.access_token
	let idToken = tokens.id_token
	let refreshToken = tokens.refresh_token
	let accountId = tokens.account_id ?? deriveAccountId(idToken)
	let lastRefresh = authData.last_refresh

	const currentTime = now()
	const refreshRequired =
		ensureFresh &&
		shouldRefreshAccessToken(accessToken, lastRefresh, currentTime)
	const accessTokenExpired =
		ensureFresh && isAccessTokenExpired(accessToken, currentTime)
	const needsRefresh = refreshRequired && typeof refreshToken === "string"

	if (needsRefresh && typeof refreshToken === "string") {
		let refreshed: RefreshOutcome | undefined
		try {
			refreshed = await refreshChatGptTokens(
				refreshToken,
				clientId,
				issuer,
				tokenUrl,
				fetch,
			)
		} catch (error) {
			if (accessTokenExpired) {
				throw new Error(
					"ChatGPT OAuth refresh failed. Run `codex login` to refresh your Codex subscription OAuth session.",
					{ cause: error },
				)
			}
		}

		if (!refreshed) {
			if (accessTokenExpired) {
				throw new Error(
					"ChatGPT OAuth refresh failed. Run `codex login` to refresh your Codex subscription OAuth session.",
				)
			}
		} else {
			accessToken = refreshed.accessToken
			idToken = refreshed.idToken ?? idToken
			refreshToken = refreshed.refreshToken ?? refreshToken
			accountId = refreshed.accountId ?? accountId
			lastRefresh = currentTime.toISOString()

			const nextAuthData: AuthFile = {
				...authData,
				auth_mode: authData.auth_mode ?? "chatgpt",
				tokens: {
					id_token: idToken,
					access_token: accessToken,
					refresh_token: refreshToken,
					account_id: accountId,
				},
				last_refresh: lastRefresh,
			}

			if (readResult.sourceType === "keychain" && readResult.keychainAccount) {
				await writeCodexKeychainAuth(
					readResult.keychainAccount,
					nextAuthData,
					runCommand ?? defaultRunCommand,
				)
			} else {
				const writePath = resolveWritePath(readResult.path ?? authFilePath)
				await writeAuthFile(writePath, nextAuthData)
			}
		}
	} else if (refreshRequired && accessTokenExpired) {
		throw new Error(
			"ChatGPT OAuth refresh token not found. Run `codex login` to refresh your Codex subscription OAuth session.",
		)
	}

	if (typeof accessToken !== "string" || accessToken.length === 0) {
		throw new Error(
			"ChatGPT access token not found. Run `codex login` to create auth.json.",
		)
	}

	if (typeof accountId !== "string" || accountId.length === 0) {
		throw new Error(
			"ChatGPT account id not found in auth.json. Run `codex login` to create auth.json.",
		)
	}

	return {
		accessToken,
		accountId,
		idToken,
		refreshToken,
		sourcePath: readResult.path ?? resolveWritePath(authFilePath),
		sourceType: readResult.sourceType ?? "file",
		lastRefresh,
	}
}
