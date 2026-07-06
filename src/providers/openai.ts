import OpenAI from "openai";
import type { AIProvider, ChatMessage, StreamCallbacks } from "../share/types/types";

export class OpenAIProvider implements AIProvider {
    private client: OpenAI;

    constructor(apiKey: string, private readonly model: string = "gpt-4o-mini") {
        this.client = new OpenAI({
            apiKey: apiKey || process.env.OPENAI_API_KEY || "",
        });
    }

    async streamChat(messages: ChatMessage[], callbacks: StreamCallbacks): Promise<void> {
        try {
            const systemMessage = messages.find(
                (m) => m.role === "system"
            );

            const formattedMessages = messages
                .filter(
                    (m) => m.role !== "system"
                )
                .map((m) => ({
                    role: m.role,
                    content: m.content,
                }));

            const stream = await this.client.chat.completions.create({
                model: this.model,
                messages: [
                    ...(systemMessage
                        ? [{
                            role: "system" as const,
                            content: systemMessage.content
                        }]
                        : []),
                    ...formattedMessages
                ],
                stream: true,
                stream_options: {
                    include_usage: true
                },
                temperature: 0.2,
            });

            let inputTokens = 0;
            let outputTokens = 0;

            for await (const chunk of stream) {
                const content = chunk.choices?.[0]?.delta?.content;
                if (content) {
                    callbacks.onToken(content);
                }

                if (chunk.usage) {
                    inputTokens = chunk.usage.prompt_tokens || 0;
                    outputTokens = chunk.usage.completion_tokens || 0;
                }
            }

            const cost = (inputTokens / 1_000_000) * 0.15 + (outputTokens / 1_000_000) * 0.60;
            console.log(`[OpenAI] Model: ${this.model}, Input Tokens: ${inputTokens}, Output Tokens: ${outputTokens}, Cost: $${cost.toFixed(6)}`);

            if (callbacks.onComplete) {
                callbacks.onComplete({
                    inputTokens,
                    outputTokens,
                    cost
                });
            }

        } catch (error) {
            callbacks.onError(error as Error);
        }
    }
}