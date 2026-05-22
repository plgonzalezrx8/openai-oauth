import {
	type CodexOAuthClient,
	collectTerminalResponseFromSse,
	normalizeCodexResponsesBody,
} from "../../openai-oauth-core/src/index.js"
import {
	copyUpstreamResponse,
	corsHeaders,
	isRecord,
	sseHeaders,
	toErrorResponse,
	toJsonResponse,
	usesServerReplayState,
} from "./shared.js"
import type { OpenAIOAuthServerOptions } from "./types.js"

export const handleResponsesRequest = async (
	request: Request,
	settings: OpenAIOAuthServerOptions,
	client: CodexOAuthClient,
): Promise<Response> => {
	let body: unknown
	try {
		body = await request.json()
	} catch {
		return toErrorResponse("Request body must be valid JSON.")
	}

	if (!isRecord(body)) {
		return toErrorResponse("Request body must be a JSON object.")
	}

	if (Array.isArray(settings.models) && settings.models.length > 0) {
		if (
			typeof body.model !== "string" ||
			!settings.models.includes(body.model)
		) {
			return toErrorResponse(
				typeof body.model === "string"
					? `Model ${body.model} is not in the configured model allowlist.`
					: "Request body must include a string `model` from the configured model allowlist.",
			)
		}
	}

	if (usesServerReplayState(body)) {
		return toErrorResponse(
			"Stateless Codex responses endpoint does not support `previous_response_id` or `item_reference`. Replay the full conversation history in `input` on each request.",
		)
	}

	const wantsStream = body.stream === true
	const upstream = await client.request("/responses", {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
		},
		body: JSON.stringify(
			normalizeCodexResponsesBody(body, {
				forceStream: true,
				instructions: settings.instructions,
				store: settings.store,
			}),
		),
	})

	if (!upstream.ok) {
		return copyUpstreamResponse(upstream)
	}

	if (wantsStream) {
		return new Response(upstream.body, {
			status: upstream.status,
			headers: {
				...sseHeaders,
				...corsHeaders,
			},
		})
	}

	const completed = await collectTerminalResponseFromSse(
		upstream.body ?? new ReadableStream(),
	)
	return toJsonResponse(completed)
}
