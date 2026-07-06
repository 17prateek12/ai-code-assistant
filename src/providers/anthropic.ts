import Anthropic from "@anthropic-ai/sdk";
import type { AIProvider, ChatMessage, StreamCallbacks } from "../share/types/types";

export class AnthropicProvider implements AIProvider {
    private client: Anthropic;

    constructor(apiKey: string, private readonly model: string = "claude-haiku-4-5") {
        this.client = new Anthropic({
            apiKey,
        });
    }

    async streamChat(messages: ChatMessage[], callbacks: StreamCallbacks): Promise<void> {
        try {
            const systemMessage = messages.find(
                (m) => m.role === "system"
            );

            const formattedMessage = messages
                .filter(
                    (
                        m
                    ): m is {
                        role: "user" | "assistant";
                        content: string;
                    } => m.role !== "system"
                )
                .map((m) => ({
                    role: m.role,
                    content: m.content,
                }));
                
            const stream = await this.client.messages.stream({
                model: this.model,
                max_tokens: 4096,
                system: systemMessage?.content,
                messages: formattedMessage,
            });

            stream.on("text", (text) => {
                callbacks.onToken(text);
            });

            stream.on("end", async () => {
                try {
                    const finalMessage = await stream.finalMessage();
                    const inputTokens = finalMessage.usage.input_tokens;
                    const outputTokens = finalMessage.usage.output_tokens;
                    
                    const cost = (inputTokens / 1_000_000) * 1.0 + (outputTokens / 1_000_000) * 5.0;
                    
                    console.log(`[Anthropic] Model: ${this.model}, Input Tokens: ${inputTokens}, Output Tokens: ${outputTokens}, Cost: $${cost.toFixed(6)}`);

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
            });

            stream.on("error", (error) => {
                callbacks.onError(error as Error);
            });
        } catch (error) {
            callbacks.onError(error as Error);
        }
    }
}