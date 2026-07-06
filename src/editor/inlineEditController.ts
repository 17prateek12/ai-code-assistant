import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { ProviderManager } from '../providers/providerManager';
import { ConfidenceService } from '../context/confidenceService';
import { GitAgentHookRunner } from '../workflows/gitagentHookRunner';

export class InlineEditController {
    private isEditing: boolean = false;
    private originalText: string = "";
    private targetRange: vscode.Range | null = null;
    private activeEditor: vscode.TextEditor | null = null;
    private statusBarItem: vscode.StatusBarItem | null = null;
    
    private tempFilePath: string | null = null;
    private finalReplacementText: string = "";

    constructor(private readonly context: vscode.ExtensionContext) {}

    private getWorkspaceRoot(): string | null {
        return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || null;
    }

    public async triggerInlineEdit(editor: vscode.TextEditor) {
        if (this.isEditing) {
            vscode.window.showWarningMessage("An inline edit is already in progress.");
            return;
        }

        // 1. Get API Key
        const apiKey = await this.context.secrets.get("anthropic-api-key");
        if (!apiKey) {
            vscode.window.showErrorMessage("Missing Anthropic API Key. Please set it in the AI Chat sidebar first.");
            return;
        }

        // 2. Determine selection range
        const selection = editor.selection;
        let range: vscode.Range;
        let selectedText: string;

        if (selection.isEmpty) {
            const line = editor.document.lineAt(selection.active.line);
            range = line.range;
            selectedText = line.text;
        } else {
            range = new vscode.Range(selection.start, selection.end);
            selectedText = editor.document.getText(range);
        }

        // 3. Show Input Box for user prompt
        const prompt = await vscode.window.showInputBox({
            prompt: "What edits would you like to make to the selected code?",
            placeHolder: "e.g., Add input validation, convert to arrow function, etc."
        });

        if (!prompt) return;

        this.isEditing = true;
        this.activeEditor = editor;
        this.originalText = selectedText;
        this.targetRange = range;
        this.finalReplacementText = "";

        // 4. Create temporary file for Diff Editor
        const root = this.getWorkspaceRoot();
        if (!root) {
            vscode.window.showErrorMessage("No active workspace folder to write edits.");
            this.cleanup();
            return;
        }

        const tempDir = path.join(root, ".ai", "temp");
        if (!fs.existsSync(tempDir)) {
            fs.mkdirSync(tempDir, { recursive: true });
        }

        const ext = path.extname(editor.document.fileName);
        this.tempFilePath = path.join(tempDir, `temp_edit_${Date.now()}${ext}`);
        
        // Copy original file content to the temp file
        const fullContent = editor.document.getText();
        fs.writeFileSync(this.tempFilePath, fullContent, "utf-8");

        // Set VS Code Context Key for Keyboard Shortcuts
        await vscode.commands.executeCommand('setContext', 'hybrid-ai-assistant.isInlineEditing', true);

        // Create Status Bar Tip
        this.statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
        this.statusBarItem.text = "$(sparkle) AI Edit: [Ctrl+Enter] to Accept | [Esc] to Reject";
        this.statusBarItem.tooltip = "Keyboard shortcuts for the current inline edit proposal";
        this.statusBarItem.show();

        vscode.window.setStatusBarMessage("$(sparkle) AI is generating changes...", 3000);

        // Open Side-by-Side Diff View immediately
        const originalUri = editor.document.uri;
        const tempUri = vscode.Uri.file(this.tempFilePath);
        await vscode.commands.executeCommand("vscode.diff", originalUri, tempUri, "AI Edit Preview");

        try {
            // 5. Generate replacement from LLM
            const providerManager = new ProviderManager(apiKey);
            const provider = providerManager.getProvider();

            const relativePath = path.relative(root, editor.document.uri.fsPath);

            const systemPrompt = `You are a precise inline code editing assistant.
Your task is to write the replacement code block for the selected text based on the user's instructions.

Context of the file (${relativePath}):
====================
${fullContent}
====================

Selected code to replace:
====================
${selectedText}
====================

Instruction:
${prompt}

CRITICAL RULES:
1. Return ONLY the direct replacement code block.
2. DO NOT wrap the output in markdown code blocks (\`\`\`js or similar).
3. DO NOT include any comments, conversational text, explanations, or warnings.
4. Preserve indentation matching the original selected code.`;

            const messages = [
                { role: "user" as const, content: "Generate the replacement code." }
            ];

            let replacementAccumulator = "";

            await vscode.window.withProgress({
                location: vscode.ProgressLocation.Notification,
                title: "Streaming inline code changes to diff preview...",
                cancellable: false
            }, async () => {
                return new Promise<void>(async (resolve, reject) => {
                    await provider.streamChat(
                        [
                            { role: "system", content: systemPrompt },
                            ...messages
                        ],
                        {
                            onToken: (token) => {
                                if (!this.isEditing || !this.tempFilePath) return;
                                replacementAccumulator += token;

                                // Clean up fences if LLM added them
                                let cleanReplacement = replacementAccumulator;
                                if (cleanReplacement.startsWith("```")) {
                                    const lines = cleanReplacement.split("\n");
                                    if (lines[0].startsWith("```")) lines.shift();
                                    if (lines[lines.length - 1].startsWith("```")) lines.pop();
                                    cleanReplacement = lines.join("\n");
                                }

                                this.finalReplacementText = cleanReplacement;

                                // Overwrite the target range in the temp file content
                                const documentLines = fullContent.split("\n");
                                const beforeText = documentLines.slice(0, range.start.line).join("\n") + (range.start.line > 0 ? "\n" : "");
                                const afterText = (range.end.line < documentLines.length - 1 ? "\n" : "") + documentLines.slice(range.end.line + 1).join("\n");

                                // Assemble temp content and write to disk
                                const tempContent = beforeText + cleanReplacement + afterText;
                                fs.writeFileSync(this.tempFilePath!, tempContent, "utf-8");
                            },
                            onComplete: () => {
                                resolve();
                            },
                            onError: (err) => {
                                console.error("[InlineEdit] LLM stream error:", err);
                                reject(err);
                            }
                        }
                    );
                });
            });

        } catch (err) {
            vscode.window.showErrorMessage(`Inline edit failed: ${(err as Error).message}`);
            this.cleanup();
        }
    }

    public async accept() {
        if (!this.isEditing || !this.activeEditor || !this.targetRange) return;

        // Run pre-commit hook checks
        vscode.window.setStatusBarMessage("$(sync~spin) Running pre-commit validation checks...", 3000);
        const hookResult = await GitAgentHookRunner.runPreCommitHook();
        if (!hookResult.success) {
            const userChoice = await vscode.window.showWarningMessage(
                `⚠️ AI pre-commit hook validation failed:\n${hookResult.output.substring(0, 100)}...\nDo you still want to accept this edit?`,
                "Accept Anyway", "Discard"
            );
            if (userChoice !== "Accept Anyway") {
                await this.reject();
                return;
            }
        }

        // Apply changes back to the active original editor buffer
        const cleanReplacement = this.finalReplacementText;
        
        await this.activeEditor.edit(editBuilder => {
            editBuilder.replace(this.targetRange!, cleanReplacement);
        });

        // Reinforce vector retrieval success
        const confidenceService = new ConfidenceService();
        confidenceService.reinforceSuccess('vector');

        vscode.window.showInformationMessage("AI changes committed.");
        
        // Run post-commit hook
        await GitAgentHookRunner.runPostCommitHook();

        // Close the Diff Editor
        await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
        this.cleanup();
    }

    public async reject() {
        if (!this.isEditing) return;

        // Reinforce vector retrieval failure
        const confidenceService = new ConfidenceService();
        confidenceService.reinforceFailure('vector');

        vscode.window.showInformationMessage("AI changes discarded.");

        // Close the Diff Editor
        await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
        this.cleanup();
    }

    private cleanup() {
        if (this.statusBarItem) {
            this.statusBarItem.dispose();
            this.statusBarItem = null;
        }

        // Clean up temporary file
        if (this.tempFilePath && fs.existsSync(this.tempFilePath)) {
            try {
                fs.unlinkSync(this.tempFilePath);
            } catch (err) {
                console.error("[InlineEdit] Failed to delete temp file:", err);
            }
            this.tempFilePath = null;
        }

        // Reset VS Code Context Key
        vscode.commands.executeCommand('setContext', 'hybrid-ai-assistant.isInlineEditing', false);

        this.originalText = "";
        this.targetRange = null;
        this.isEditing = false;
        this.activeEditor = null;
        this.finalReplacementText = "";
    }
}
