import { promises as fs } from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, test, vi } from "vitest"
import { createOpenAIOAuth } from "../src/index.js"

const createAuthFile = async (): Promise<string> => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "provider-oauth-"))
	const authPath = path.join(root, "auth.json")
	await fs.writeFile(
		authPath,
		JSON.stringify(
			{
				tokens: {
					access_token: "access-token",
					account_id: "acct-1",
				},
			},
			null,
			2,
		),
		"utf-8",
	)
	return authPath
}

describe("openai oauth provider", () => {
	test("defaults Responses requests to local store:false before prompt conversion", async () => {
		const authFilePath = await createAuthFile()
		const requests: unknown[] = []
		const fetch = vi.fn(
			async (_input: RequestInfo | URL, init?: RequestInit) => {
				requests.push(JSON.parse(String(init?.body)))
				return new Response(
					new ReadableStream<Uint8Array>({
						start(controller) {
							controller.close()
						},
					}),
					{
						status: 200,
						headers: { "Content-Type": "text/event-stream" },
					},
				)
			},
		)

		try {
			const provider = createOpenAIOAuth({
				authFilePath,
				ensureFresh: false,
				fetch,
			})

			await provider("gpt-5.5").doStream({
				prompt: [
					{
						role: "user",
						content: [{ type: "text", text: "Use the weather tool." }],
					},
					{
						role: "assistant",
						content: [
							{
								type: "tool-call",
								toolCallId: "call_1",
								toolName: "weather",
								input: { city: "San Francisco" },
								providerOptions: {
									openai: { itemId: "fc_1" },
								},
							},
						],
					},
					{
						role: "tool",
						content: [
							{
								type: "tool-result",
								toolCallId: "call_1",
								toolName: "weather",
								output: { type: "json", value: { tempC: 21 } },
							},
						],
					},
				],
			})

			expect(requests).toHaveLength(1)
			expect(requests[0]).toMatchObject({
				store: false,
				input: [
					{
						role: "user",
						content: [{ type: "input_text", text: "Use the weather tool." }],
					},
					{
						id: "fc_1",
						type: "function_call",
						call_id: "call_1",
						name: "weather",
						arguments: '{"city":"San Francisco"}',
					},
					{
						type: "function_call_output",
						call_id: "call_1",
						output: '{"tempC":21}',
					},
				],
			})
		} finally {
			await fs.rm(path.dirname(authFilePath), {
				recursive: true,
				force: true,
			})
		}
	})
})
