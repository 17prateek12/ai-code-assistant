import * as vscode from 'vscode';
import * as path from 'path';
import { ProviderManager } from '../providers/providerManager';
import { ChatMessage } from '../share/types/types';

export class InlineEditController {
    private activeDecoration: vscode.TextEditorDecorationType | null = null;
    private originalText: string = "";
    private targetRange: vscode.Range | null = null;
    private isEditing: boolean = false;
    private activeEditor: vscode.TextEditor | null = null;
    private statusBarItem: vscode.StatusBarItem | null = null;
    private editPromiseChain: Promise<boolean> = Promise.resolve(true);

    constructor(private readonly context: vscode.ExtensionContext) {}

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
        this.editPromiseChain = Promise.resolve(true);

        // Set VS Code Context Key for Keyboard Shortcuts
        await vscode.commands.executeCommand('setContext', 'hybrid-ai-assistant.isInlineEditing', true);

        // Create Status Bar tip
        this.statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
        this.statusBarItem.text = "$(sparkle) AI Edit: [Ctrl+Enter] to Accept | [Esc] to Reject";
        this.statusBarItem.tooltip = "Keyboard shortcuts for the current inline edit proposal";
        this.statusBarItem.show();

        // Create highlight decoration type
        this.activeDecoration = vscode.window.createTextEditorDecorationType({
            backgroundColor: 'rgba(74, 222, 128, 0.25)',
            border: '1px solid rgba(74, 222, 128, 0.5)'
        });
        editor.setDecorations(this.activeDecoration, [range]);

        vscode.window.setStatusBarMessage("$(sparkle) AI is generating changes...", 3000);

        try {
            // 4. Generate replacement from LLM
            const providerManager = new ProviderManager(apiKey);
            const provider = providerManager.getProvider();

            const fullFileContent = editor.document.getText();
            const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
            const relativePath = workspaceFolder
                ? path.relative(workspaceFolder.uri.fsPath, editor.document.uri.fsPath)
                : editor.document.uri.fsPath;

            const systemPrompt = `You are a precise inline code editing assistant.
Your task is to write the replacement code block for the selected text based on the user's instructions.

Context of the file (${relativePath}):
====================
${fullFileContent}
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

            const messages: ChatMessage[] = [
                { role: "user", content: "Generate the replacement code." }
            ];

            let replacementText = "";
            
            // Show progress indicator
            await vscode.window.withProgress({
                location: vscode.ProgressLocation.Notification,
                title: "Streaming inline code changes...",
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
                                if (!this.isEditing || !this.activeEditor || !this.targetRange) return;
                                replacementText += token;

                                // Queue editor updates sequentially in the Promise chain
                                this.editPromiseChain = this.editPromiseChain.then(async () => {
                                    if (!this.isEditing || !this.activeEditor || !this.targetRange) return false;

                                    let cleanText = replacementText;
                                    if (cleanText.startsWith("```")) {
                                        const lines = cleanText.split("\n");
                                        if (lines[0].startsWith("```")) {
                                            lines.shift();
                                        }
                                        if (lines[lines.length - 1].startsWith("```")) {
                                            lines.pop();
                                        }
                                        cleanText = lines.join("\n");
                                    }

                                    const success = await this.activeEditor.edit(editBuilder => {
                                        editBuilder.replace(this.targetRange!, cleanText);
                                    }, { undoStopBefore: false, undoStopAfter: false });

                                    if (success && this.activeEditor) {
                                        const startPosition = range.start;
                                        const lines = cleanText.split("\n");
                                        const endLine = range.start.line + lines.length - 1;
                                        const endCharacter = lines.length > 1
                                            ? lines[lines.length - 1].length
                                            : range.start.character + cleanText.length;
                                        
                                        this.targetRange = new vscode.Range(startPosition, new vscode.Position(endLine, endCharacter));
                                        this.activeEditor.setDecorations(this.activeDecoration!, [this.targetRange]);
                                    }
                                    return success;
                                });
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

            // Keep highlighting active for user review after stream completes

        } catch (err) {
            vscode.window.showErrorMessage(`Inline edit failed: ${(err as Error).message}`);
            this.cleanup();
        }
    }

    public async accept() {
        if (!this.isEditing || !this.activeEditor) return;
        vscode.window.showInformationMessage("AI changes committed.");
        this.cleanup();
    }

    public async reject() {
        if (!this.isEditing || !this.activeEditor) return;
        
        if (this.targetRange && this.originalText !== undefined) {
            vscode.window.setStatusBarMessage("$(arrow-left) Reverting changes...", 2000);
            
            // Wait for any pending edits in stream to finish, then revert
            await this.editPromiseChain;
            await this.activeEditor.edit(editBuilder => {
                editBuilder.replace(this.targetRange!, this.originalText);
            });
        }
        
        vscode.window.showInformationMessage("AI changes discarded.");
        this.cleanup();
    }

    private cleanup() {
        if (this.activeDecoration) {
            this.activeDecoration.dispose();
            this.activeDecoration = null;
        }
        if (this.statusBarItem) {
            this.statusBarItem.dispose();
            this.statusBarItem = null;
        }

        // Reset VS Code Context Key
        vscode.commands.executeCommand('setContext', 'hybrid-ai-assistant.isInlineEditing', false);

        this.originalText = "";
        this.targetRange = null;
        this.isEditing = false;
        this.activeEditor = null;
    }
}
