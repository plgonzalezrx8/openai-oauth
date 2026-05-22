import { generateText } from "ai"
import type { OpenAIOAuthProvider } from "../../openai-oauth-provider/src/index.js"
import {
	createToolSet,
	toModelMessages,
	toToolChoice,
} from "./chat-messages.js"
import { streamChatCompletions } from "./chat-stream.js"
import { emitRequestLog } from "./logging.js"
import {
	PREFERRED_CODEX_MODEL,
	selectDefaultOpenAIOAuthModel,
} from "./models.js"
import {
	isRecord,
	mapFinishReason,
	summarizeChatRequest,
	toErrorResponse,
	toJsonResponse,
	toUsage,
} from "./shared.js"
import type {
	ChatCompletionResultShape,
	ChatRequest,
	OpenAIOAuthServerLogEvent,
} from "./types.js"

const isChatRequest = (value: unknown): value is ChatRequest =>
	isRecord(value) &&
	(value.messages === undefined || Array.isArray(value.messages))

const toChatCompletionResponse = (
	result: ChatCompletionResultShape,
	request: ChatRequest,
): Response => {
	const toolCalls = result.toolCalls.map((toolCall) => ({
		id: toolCall.toolCallId,
		type: "function",
		function: {
			name: toolCall.toolName,
			arguments: JSON.stringify(toolCall.input),
		},
	}))

	return toJsonResponse({
		id: `chatcmpl_${crypto.randomUUID()}`,
		object: "chat.completion",
		created: Math.floor(Date.now() / 1000),
		model: request.model,
		choices: [
			{
				index: 0,
				message: {
					role: "assistant",
					content: result.text.length > 0 ? result.text : null,
					tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
				},
				finish_reason: mapFinishReason(result.finishReason),
			},
		],
		usage: toUsage(result.usage),
	})
}

export const handleChatCompletionsRequest = async (
	request: Request,
	provider: OpenAIOAuthProvider,
	logger: ((event: OpenAIOAuthServerLogEvent) => void) | undefined,
	resolveModels?: () => Promise<string[]>,
	modelAllowlist?: readonly string[],
): Promise<Response> => {
	const requestId = crypto.randomUUID()
	const startedAt = Date.now()
	let body: unknown

	try {
		body = await request.json()
	} catch {
		return toErrorResponse("Request body must be valid JSON.")
	}

	if (!isChatRequest(body) || !Array.isArray(body.messages)) {
		emitRequestLog(logger, {
			type: "chat_error",
			requestId,
			path: "/v1/chat/completions",
			durationMs: Date.now() - startedAt,
			message: "`messages` must be an array.",
		})
		return toErrorResponse("`messages` must be an array.")
	}

	const effectiveModel =
		typeof body.model === "string" && body.model.length > 0
			? body.model
			: ((await resolveModels?.()
					.then(selectDefaultOpenAIOAuthModel)
					.catch(() => PREFERRED_CODEX_MODEL)) ?? PREFERRED_CODEX_MODEL)
	const normalizedBody: ChatRequest = {
		...body,
		model: effectiveModel,
	}

	if (
		Array.isArray(modelAllowlist) &&
		modelAllowlist.length > 0 &&
		!modelAllowlist.includes(effectiveModel)
	) {
		return toErrorResponse(
			`Model ${effectiveModel} is not in the configured model allowlist.`,
		)
	}

	emitRequestLog(logger, {
		type: "chat_request",
		requestId,
		path: "/v1/chat/completions",
		...summarizeChatRequest(normalizedBody),
	})

	if (normalizedBody.stream === true) {
		return streamChatCompletions(normalizedBody, provider, {
			logger,
			requestId,
			startedAt,
		})
	}

	try {
		const result = await generateText({
			model: provider(effectiveModel),
			messages: toModelMessages(normalizedBody.messages ?? []),
			tools: createToolSet(normalizedBody.tools),
			toolChoice: toToolChoice(normalizedBody.tool_choice),
			temperature: normalizedBody.temperature,
			topP: normalizedBody.top_p,
			stopSequences:
				typeof normalizedBody.stop === "string"
					? [normalizedBody.stop]
					: Array.isArray(normalizedBody.stop)
						? normalizedBody.stop
						: undefined,
			maxOutputTokens: normalizedBody.max_tokens,
			providerOptions: {
				openai: {
					parallelToolCalls: normalizedBody.parallel_tool_calls,
					reasoningEffort: normalizedBody.reasoning_effort,
				},
			},
		})

		emitRequestLog(logger, {
			type: "chat_response",
			requestId,
			path: "/v1/chat/completions",
			status: 200,
			stream: false,
			durationMs: Date.now() - startedAt,
			finishReason: result.finishReason,
			usage: result.usage,
		})

		return toChatCompletionResponse(result, normalizedBody)
	} catch (error) {
		emitRequestLog(logger, {
			type: "chat_error",
			requestId,
			path: "/v1/chat/completions",
			durationMs: Date.now() - startedAt,
			message:
				error instanceof Error ? error.message : "Unexpected server error.",
		})
		throw error
	}
}
