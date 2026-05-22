const SSE_SEPARATOR = /\r?\n\r?\n/

export type ServerSentEvent = {
	event?: string
	data?: string
}

const parseEventBlock = (block: string): ServerSentEvent => {
	const event: ServerSentEvent = {}
	const dataLines: string[] = []

	for (const line of block.split(/\r?\n/)) {
		if (line.startsWith("event:")) {
			event.event = line.slice(6).trim()
			continue
		}

		if (line.startsWith("data:")) {
			dataLines.push(line.slice(5).trimStart())
		}
	}

	if (dataLines.length > 0) {
		event.data = dataLines.join("\n")
	}

	return event
}

export async function* iterateServerSentEvents(
	stream: ReadableStream<Uint8Array>,
): AsyncGenerator<ServerSentEvent> {
	const reader = stream.getReader()
	const decoder = new TextDecoder()
	let buffer = ""

	try {
		while (true) {
			const { value, done } = await reader.read()
			if (done) {
				break
			}

			buffer += decoder.decode(value, { stream: true })
			const blocks = buffer.split(SSE_SEPARATOR)
			buffer = blocks.pop() ?? ""

			for (const block of blocks) {
				if (block.trim().length > 0) {
					yield parseEventBlock(block)
				}
			}
		}

		if (buffer.trim().length > 0) {
			yield parseEventBlock(buffer)
		}
	} finally {
		reader.releaseLock()
	}
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value)

export const collectTerminalResponseFromSse = async (
	stream: ReadableStream<Uint8Array>,
): Promise<Record<string, unknown>> => {
	let completedResponse: Record<string, unknown> | undefined
	let incompleteResponse: Record<string, unknown> | undefined
	let latestError: unknown

	for await (const event of iterateServerSentEvents(stream)) {
		if (typeof event.data !== "string" || event.data.length === 0) {
			continue
		}

		try {
			const parsed = JSON.parse(event.data)
			if (!isRecord(parsed)) {
				continue
			}

			if (event.event === "error") {
				latestError = parsed
				continue
			}

			const response = parsed.response
			if (isRecord(response)) {
				if (
					event.event === "response.completed" ||
					response.status === "completed"
				) {
					completedResponse = response
					continue
				}

				if (
					event.event === "response.incomplete" ||
					response.status === "incomplete"
				) {
					incompleteResponse = response
					continue
				}

				if (event.event === "response.failed" || response.status === "failed") {
					latestError = response
				}
			}
		} catch {}
	}

	if (completedResponse) {
		return completedResponse
	}

	if (incompleteResponse) {
		return incompleteResponse
	}

	throw new Error(
		`No terminal response found in SSE stream.${latestError ? ` Last error: ${JSON.stringify(latestError)}` : ""}`,
	)
}

export const collectCompletedResponseFromSse = async (
	stream: ReadableStream<Uint8Array>,
): Promise<Record<string, unknown>> => {
	let response: Record<string, unknown>
	try {
		response = await collectTerminalResponseFromSse(stream)
	} catch (error) {
		throw new Error("No completed response found in SSE stream.", {
			cause: error,
		})
	}

	if (response.status === "completed") {
		return response
	}

	throw new Error(`No completed response found in SSE stream.`)
}
