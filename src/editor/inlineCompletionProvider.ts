import * as vscode from 'vscode';
import * as path from 'path';
import { ProviderManager } from '../providers/providerManager';

export class InlineCompletionProvider implements vscode.InlineCompletionItemProvider {
    private debounceTimeout: NodeJS.Timeout | null = null;

    constructor(private readonly context: vscode.ExtensionContext) {}

    public async provideInlineCompletionItems(
        document: vscode.TextDocument,
        position: vscode.Position,
        completionContext: vscode.InlineCompletionContext,
        token: vscode.CancellationToken
    ): Promise<vscode.InlineCompletionList | vscode.InlineCompletionItem[] | undefined> {
        console.log(`[InlineCompletion] provideInlineCompletionItems called (triggerKind: ${completionContext.triggerKind}).`);
        if (token.isCancellationRequested) {
            console.log("[InlineCompletion] Cancelled early.");
            return undefined;
        }

        // 1. Get API Key
        const apiKey = await this.context.secrets.get("anthropic-api-key");
        if (!apiKey) {
            console.warn("[InlineCompletion] Missing Anthropic API Key. Autocomplete skipped.");
            return undefined;
        }

        // Debounce LLM requests to prevent spamming on fast keystrokes (wait 600ms of inactivity)
        return new Promise((resolve) => {
            if (this.debounceTimeout) {
                clearTimeout(this.debounceTimeout);
            }

            this.debounceTimeout = setTimeout(async () => {
                if (token.isCancellationRequested) {
                    resolve(undefined);
                    return;
                }

                try {
                    const result = await this.fetchCompletion(document, position, apiKey, token);
                    resolve(result);
                } catch (err) {
                    console.error("[InlineCompletionProvider] Autocomplete error:", err);
                    resolve(undefined);
                }
            }, 600);
        });
    }

    private async fetchCompletion(
        document: vscode.TextDocument,
        position: vscode.Position,
        apiKey: string,
        token: vscode.CancellationToken
    ): Promise<vscode.InlineCompletionItem[] | undefined> {
        const line = document.lineAt(position.line);
        const linePrefix = line.text.substring(0, position.character);

        // Fetch surrounding lines context (50 lines above, 15 lines below)
        const startLineNum = Math.max(0, position.line - 50);
        const endLineNum = Math.min(document.lineCount - 1, position.line + 15);

        let beforeCursor = "";
        for (let i = startLineNum; i < position.line; i++) {
            beforeCursor += document.lineAt(i).text + "\n";
        }
        beforeCursor += linePrefix;

        let afterCursor = document.lineAt(position.line).text.substring(position.character) + "\n";
        for (let i = position.line + 1; i <= endLineNum; i++) {
            afterCursor += document.lineAt(i).text + "\n";
        }

        const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
        const relativePath = workspaceFolder
            ? path.relative(workspaceFolder.uri.fsPath, document.uri.fsPath)
            : document.uri.fsPath;

        const systemPrompt = `You are a precise ghost-text inline completion engine.
Your task is to write only the next code lines starting from the cursor position to complete the block.

File context (${relativePath}):
=== CODE BEFORE CURSOR ===
${beforeCursor}
=== END CODE BEFORE CURSOR ===

=== CODE AFTER CURSOR ===
${afterCursor}
=== END CODE AFTER CURSOR ===

CRITICAL RULES:
1. Return ONLY the code lines that complete the statement starting from the cursor.
2. DO NOT wrap the output in markdown code blocks (\`\`\` or similar).
3. DO NOT include any conversational comments, warnings, or explanations.
4. Keep completions concise and matching the indentation level of the cursor.`;

        const providerManager = new ProviderManager(apiKey);
        const provider = providerManager.getProvider();

        if (token.isCancellationRequested) {
            console.log("[InlineCompletion] Cancelled before stream.");
            return undefined;
        }

        let completionText = "";
        console.log("[InlineCompletion] Sending LLM stream completion request...");

        await new Promise<void>(async (resolve, reject) => {
            try {
                token.onCancellationRequested(() => {
                    reject(new Error("Cancelled"));
                });

                await provider.streamChat(
                    [
                        { role: "system", content: systemPrompt },
                        { role: "user" as const, content: "Generate the completion text." }
                    ],
                    {
                        onToken: (t) => {
                            if (token.isCancellationRequested) {
                                reject(new Error("Cancelled"));
                                return;
                            }
                            completionText += t;
                        },
                        onComplete: () => resolve(),
                        onError: (err) => reject(err)
                    }
                );
            } catch (err) {
                reject(err);
            }
        });

        if (token.isCancellationRequested || !completionText.trim()) {
            console.log("[InlineCompletion] Cancelled or empty output received.");
            return undefined;
        }

        // Clean up markdown fences if LLM wrapped it
        let cleanText = completionText;
        if (cleanText.startsWith("```")) {
            const lines = cleanText.split("\n");
            if (lines[0].startsWith("```")) lines.shift();
            if (lines[lines.length - 1].startsWith("```")) lines.pop();
            cleanText = lines.join("\n");
        }

        console.log(`[InlineCompletion] Autocomplete generated: "${cleanText.substring(0, 50)}..."`);

        const item = new vscode.InlineCompletionItem(cleanText);
        item.range = new vscode.Range(position, position);

        return [item];
    }
}
