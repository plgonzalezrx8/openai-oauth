import { describe, expect, test } from "vitest"
import {
	resetCodexClientVersionCache,
	resolveCodexClientVersion,
	resolveOpenAIOAuthModels,
	selectDefaultOpenAIOAuthModel,
} from "../src/models.js"

describe("model discovery", () => {
	test("prefers the local codex cli version", async () => {
		resetCodexClientVersionCache()

		const version = await resolveCodexClientVersion({
			runCommand: async () => ({
				stdout: "codex-cli 0.111.0\n",
				stderr: "",
			}),
			fetchImpl: async () => {
				throw new Error("remote lookup should not run")
			},
		})

		expect(version).toBe("0.111.0")
	})

	test("falls back to the npm registry version", async () => {
		resetCodexClientVersionCache()

		const version = await resolveCodexClientVersion({
			runCommand: async () => {
				throw new Error("codex is not installed")
			},
			fetchImpl: async () =>
				new Response(
					JSON.stringify({
						version: "0.114.0",
					}),
					{
						status: 200,
						headers: {
							"Content-Type": "application/json",
						},
					},
				),
		})

		expect(version).toBe("0.114.0")
	})

	test("uses an explicit codex version override when provided", async () => {
		resetCodexClientVersionCache()

		const version = await resolveCodexClientVersion({
			codexVersion: "0.200.0",
			runCommand: async () => {
				throw new Error("local lookup should not run")
			},
			fetchImpl: async () => {
				throw new Error("remote lookup should not run")
			},
		})

		expect(version).toBe("0.200.0")
	})

	test("uses a pinned fallback when local and remote version discovery fail", async () => {
		resetCodexClientVersionCache()
		const warnings: string[] = []

		const version = await resolveCodexClientVersion({
			runCommand: async () => {
				throw new Error("codex is not installed")
			},
			fetchImpl: async () => {
				throw new Error("network unavailable")
			},
			onWarning: (message) => {
				warnings.push(message)
			},
		})

		expect(version).toBe("0.133.0")
		expect(warnings).toEqual([
			"Could not determine the Codex API version automatically. Falling back to 0.133.0. Pass a version explicitly with --codex-version if you need to override it.",
		])
	})

	test("prefers the local codex debug model catalog and filters non-api models", async () => {
		resetCodexClientVersionCache()

		const models = await resolveOpenAIOAuthModels(
			{
				baseURL: "https://chatgpt.com/backend-api/codex",
				fetch: async () => {
					throw new Error("upstream fetch should not run")
				},
				request: async () => {
					throw new Error("upstream fetch should not run")
				},
			},
			undefined,
			{
				runCommand: async (_file, args) => {
					expect(args).toEqual(["debug", "models"])
					return {
						stdout: JSON.stringify({
							models: [
								{ slug: "gpt-5.5", supported_in_api: true },
								{ slug: "gpt-5.3-codex-spark", supported_in_api: false },
								{ slug: "gpt-5.4", supported_in_api: true },
								{ slug: "gpt-5.5", supported_in_api: true },
							],
						}),
						stderr: "",
					}
				},
			},
		)

		expect(models).toEqual(["gpt-5.5", "gpt-5.4"])
		expect(selectDefaultOpenAIOAuthModel(models)).toBe("gpt-5.5")
	})

	test("returns configured models without upstream discovery", async () => {
		resetCodexClientVersionCache()

		const models = await resolveOpenAIOAuthModels(
			{
				baseURL: "https://chatgpt.com/backend-api/codex",
				fetch: async () => {
					throw new Error("upstream fetch should not run")
				},
				request: async () => {
					throw new Error("upstream fetch should not run")
				},
			},
			["gpt-5.5", "gpt-5.4", "gpt-5.5"],
		)

		expect(models).toEqual(["gpt-5.5", "gpt-5.4"])
	})
})
