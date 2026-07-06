import { ChatMessage } from "../share/types/types";

export class ChatHistoryManager {
    private async getLLMSummary(provider: any, olderText: string): Promise<string> {
        return new Promise<string>((resolve) => {
            let result = "";
            try {
                provider.streamChat(
                    [
                        { 
                            role: "system", 
                            content: "You are a context compaction assistant. Summarize the chat turns into a brief 3-sentence summary of key decisions, file paths resolved, and bug fixes." 
                        },
                        { 
                            role: "user", 
                            content: `Summarize the following developer-assistant chat turns into a brief 3-sentence summary highlighting key decisions, resolved files, and code fixes. Keep it extremely compact:\n\n${olderText}` 
                        }
                    ],
                    {
                        onToken: (token: string) => { result += token; },
                        onComplete: () => { resolve(result.trim()); },
                        onError: (err: any) => {
                            console.warn("[ChatHistoryManager] summarization error callback:", err);
                            resolve("");
                        }
                    }
                ).catch((err: any) => {
                    console.warn("[ChatHistoryManager] streamChat rejected:", err);
                    resolve("");
                });
            } catch (err) {
                console.warn("[ChatHistoryManager] Failed to stream chat for summary:", err);
                resolve("");
            }
        });
    }

    public async optimize(
        messages: ChatMessage[],
        provider?: any
    ): Promise<ChatMessage[]> {
        // Small chat does not need compaction
        if (messages.length <= 10) {
            return messages;
        }

        const charCount = messages.reduce((sum, m) => sum + m.content.length, 0);
        const estimatedTokens = Math.round(charCount / 4);

        // Compress only if we exceed 16,000 estimated tokens (approx 64,000 characters)
        if (estimatedTokens < 16000) {
            return messages;
        }

        console.log(`[ChatHistoryManager] Token compaction triggered. Estimated tokens: ${estimatedTokens}`);

        // Keep the last 6 turns raw
        const recent = messages.slice(-6);
        const older = messages.slice(0, -6);

        if (provider) {
            const olderText = older.map(m => `${m.role.toUpperCase()}: ${m.content}`).join("\n\n");
            const summary = await this.getLLMSummary(provider, olderText);
            
            if (summary) {
                console.log("[ChatHistoryManager] Context compressed successfully via LLM summarization.");
                return [
                    {
                        role: "system",
                        content: `⚠️ Note: Prior conversation history was compacted to save tokens:\n\n${summary}`
                    },
                    ...recent
                ];
            }
        }

        // Fallback to static truncation if LLM summarization fails or provider is missing
        const summarized = older.map((m) => {
            return {
                role: m.role,
                content: m.content.length > 200 ? m.content.slice(0, 200) + "..." : m.content,
            };
        });

        const compressed = summarized.slice(-4);
        return [
            ...compressed,
            ...recent
        ];
    }
}