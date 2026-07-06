import * as vscode from "vscode";
import { AIOrchestrator } from "../core/orchestrator";
import { ProviderManager } from "../providers/providerManager";
import { CodebaseScanner } from "../workflows/codebaseScanner";
import { IncrementalReviewer } from "../workflows/incrementalReviewer";
import { GitAgentMemoryManager } from "../workflows/gitagentMemory";
import { DiagnosticFixer } from "../workflows/diagnosticFixer";
import { SymbolExplainer } from "../workflows/symbolExplainer";
import { RefactoringManager } from "../workflows/refactoringManager";

export class AISidebarProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = "ai.chat";

    constructor(
        private readonly extensionUri: vscode.Uri,
        private readonly context: vscode.ExtensionContext
    ) { }

    resolveWebviewView(webviewView: vscode.WebviewView) {
        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [
                vscode.Uri.joinPath(
                    this.extensionUri,
                    "webview-ui",
                    "dist"
                )
            ]
        };



        webviewView.webview.onDidReceiveMessage(
            async (message) => {

                console.log("Received:");
                console.log(message);

                // =========================
                // WEBVIEW READY
                // =========================

                if (message.type === "webview-ready") {
                    const sessions = this.context.workspaceState.get("chat-sessions", []);
                    const activeSettings = this.context.workspaceState.get("active-settings", {
                        provider: "anthropic",
                        model: "claude-haiku-4-5"
                    });

                    // Enforce model constraints immediately on load
                    if (activeSettings.provider === "openai" && activeSettings.model !== "gpt-4o-mini") {
                        activeSettings.model = "gpt-4o-mini";
                    } else if (activeSettings.provider === "anthropic" && activeSettings.model !== "claude-haiku-4-5") {
                        activeSettings.model = "claude-haiku-4-5";
                    }

                    const anthropicStored = !!(await this.getAPIKey("anthropic-api-key"));
                    const openaiStored = !!(await this.getAPIKey("openai-api-key"));

                    webviewView.webview.postMessage({
                        type: "load-sessions",
                        payload: sessions
                    });

                    webviewView.webview.postMessage({
                        type: "active-settings",
                        payload: activeSettings
                    });

                    webviewView.webview.postMessage({
                        type: "api-keys-status",
                        payload: { anthropic: anthropicStored, openai: openaiStored }
                    });

                    return;
                }

                if (message.type === "save-sessions") {
                    await this.context.workspaceState.update("chat-sessions", message.payload);
                    return;
                }

                if (message.type === "update-settings") {
                    const { provider, model, keys } = message.payload;
                    
                    let finalModel = model;
                    if (provider === "openai" && finalModel !== "gpt-4o-mini") {
                        finalModel = "gpt-4o-mini";
                    } else if (provider === "anthropic" && finalModel !== "claude-haiku-4-5") {
                        finalModel = "claude-haiku-4-5";
                    }

                    await this.context.workspaceState.update("active-settings", { provider, model: finalModel });
                    
                    if (keys) {
                        if (keys.anthropic !== undefined) {
                            if (keys.anthropic === "") {
                                await this.deleteAPIKey("anthropic-api-key");
                            } else {
                                await this.storeAPIKey("anthropic-api-key", keys.anthropic);
                            }
                        }
                        if (keys.openai !== undefined) {
                            if (keys.openai === "") {
                                await this.deleteAPIKey("openai-api-key");
                            } else {
                                await this.storeAPIKey("openai-api-key", keys.openai);
                            }
                        }
                    }

                    const anthropicStored = !!(await this.getAPIKey("anthropic-api-key"));
                    const openaiStored = !!(await this.getAPIKey("openai-api-key"));

                    webviewView.webview.postMessage({
                        type: "active-settings",
                        payload: { provider, model: finalModel }
                    });

                    webviewView.webview.postMessage({
                        type: "api-keys-status",
                        payload: { anthropic: anthropicStored, openai: openaiStored }
                    });

                    vscode.window.showInformationMessage("AI Assistant settings updated successfully.");
                    return;
                }

                if (message.type === "save-chat") {
                    const sessions: any[] = this.context.workspaceState.get("chat-sessions", []);
                    if (sessions.length > 0) {
                        sessions[0].messages = message.payload;
                        await this.context.workspaceState.update("chat-sessions", sessions);
                    }
                    await this.context.workspaceState.update("chat-history", message.payload);
                    return;
                }

                // =========================
                // CHAT
                // =========================

                if (message.type !== "chat") {
                    return;
                }

                if (!message.payload?.messages?.length) {

                    vscode.window.showErrorMessage(
                        "No messages provided"
                    );

                    return;
                }

                const activeSettings: any = this.context.workspaceState.get("active-settings", {
                    provider: "anthropic",
                    model: "claude-haiku-4-5"
                });

                const providerType = activeSettings.provider || "anthropic";
                let selectedModel = activeSettings.model;

                // Enforce restricted models fallback to prevent 404s from stale session state
                if (providerType === "openai" && selectedModel !== "gpt-4o-mini") {
                    selectedModel = "gpt-4o-mini";
                } else if (providerType === "anthropic" && selectedModel !== "claude-haiku-4-5") {
                    selectedModel = "claude-haiku-4-5";
                }

                const secretKeyName = providerType === "openai" ? "openai-api-key" : "anthropic-api-key";
                const apiKey = await this.getAPIKey(secretKeyName);

                if (!apiKey) {
                    webviewView.webview.postMessage({
                        type: "error",
                        payload: `Missing API Key for ${providerType === "openai" ? "OpenAI" : "Anthropic"}. Please enter your key in the settings panel.`
                    });
                    return;
                }

                const messages = message.payload.messages;
                const latestMsg = messages.filter((m: any) => m.role === "user").at(-1);
                const queryText = latestMsg?.content?.trim() || "";

                if (queryText.startsWith("/doc")) {
                    try {
                        const scanner = new CodebaseScanner(this.context);
                        webviewView.webview.postMessage({
                            type: "token",
                            payload: "⚙️ Starting Map-Reduce codebase skeleton scan...\n"
                        });

                        const report = await scanner.generateDocumentation((token) => {
                            webviewView.webview.postMessage({
                                type: "token",
                                payload: token
                            });
                        });

                        webviewView.webview.postMessage({
                            type: "token",
                            payload: "\n\n📄 **Documentation Report saved to `architecture_report.md`**"
                        });
                    } catch (err) {
                        webviewView.webview.postMessage({
                            type: "token",
                            payload: `\n\n❌ Error: ${(err as Error).message}`
                        });
                    }
                    webviewView.webview.postMessage({
                        type: "complete"
                    });
                    return;
                }

                if (queryText.startsWith("/review")) {
                    try {
                        const reviewer = new IncrementalReviewer(this.context);
                        webviewView.webview.postMessage({
                            type: "token",
                            payload: "🔍 Analyzing git diff and compiler diagnostics...\n"
                        });

                        const report = await reviewer.runReview((token) => {
                            webviewView.webview.postMessage({
                                type: "token",
                                payload: token
                            });
                        });

                        webviewView.webview.postMessage({
                            type: "token",
                            payload: "\n\n📄 **Incremental Code Review saved to `review_report.md`**"
                        });
                    } catch (err) {
                        webviewView.webview.postMessage({
                            type: "token",
                            payload: `\n\n❌ Error: ${(err as Error).message}`
                        });
                    }
                    webviewView.webview.postMessage({
                        type: "complete"
                    });
                    return;
                }

                if (queryText.startsWith("/refactor")) {
                    const instruction = queryText.substring("/refactor".length).trim();
                    if (!instruction) {
                        webviewView.webview.postMessage({
                            type: "token",
                            payload: "❌ Error: Please specify a refactoring instruction. Example: `/refactor rename class X to Y`"
                        });
                    } else {
                        try {
                            const manager = new RefactoringManager(this.context);
                            webviewView.webview.postMessage({
                                type: "token",
                                payload: "⚙️ Initiating multi-file refactoring planner...\n"
                            });

                            await manager.runRefactor(instruction, (token) => {
                                webviewView.webview.postMessage({
                                    type: "token",
                                    payload: token
                                });
                            });
                        } catch (err) {
                            webviewView.webview.postMessage({
                                type: "token",
                                payload: `\n\n❌ Error: ${(err as Error).message}`
                            });
                        }
                    }
                    webviewView.webview.postMessage({
                        type: "complete"
                    });
                    return;
                }

                if (queryText.startsWith("/explain")) {
                    const symbol = queryText.substring("/explain".length).trim();
                    if (!symbol) {
                        webviewView.webview.postMessage({
                            type: "token",
                            payload: "❌ Error: Please specify a symbol to explain. Example: `/explain check-types`"
                        });
                    } else {
                        try {
                            const explainer = new SymbolExplainer(this.context);
                            webviewView.webview.postMessage({
                                type: "token",
                                payload: `⚙️ Querying codebase index for "${symbol}"...\n`
                            });

                            await explainer.explainSymbol(symbol, (token) => {
                                webviewView.webview.postMessage({
                                    type: "token",
                                    payload: token
                                });
                            });
                        } catch (err) {
                            webviewView.webview.postMessage({
                                type: "token",
                                payload: `\n\n❌ Error: ${(err as Error).message}`
                            });
                        }
                    }
                    webviewView.webview.postMessage({
                        type: "complete"
                    });
                    return;
                }

                if (queryText.startsWith("/diagnose")) {
                    try {
                        const fixer = new DiagnosticFixer(this.context);
                        webviewView.webview.postMessage({
                            type: "token",
                            payload: "⚙️ Starting active workspace diagnostics check...\n"
                        });

                        await fixer.runFix((token) => {
                            webviewView.webview.postMessage({
                                type: "token",
                                payload: token
                            });
                        });
                    } catch (err) {
                        webviewView.webview.postMessage({
                            type: "token",
                            payload: `\n\n❌ Error: ${(err as Error).message}`
                        });
                    }
                    webviewView.webview.postMessage({
                        type: "complete"
                    });
                    return;
                }

                if (queryText.startsWith("/remember")) {
                    const fact = queryText.substring("/remember".length).trim();
                    if (!fact) {
                        webviewView.webview.postMessage({
                            type: "token",
                            payload: "❌ Error: Please specify a fact to remember. Example: `/remember Use HSL tailored colors for CSS styling`"
                        });
                    } else {
                        try {
                            const memoryManager = new GitAgentMemoryManager(this.context);
                            webviewView.webview.postMessage({
                                type: "token",
                                payload: `🧠 Saving fact: "${fact}"...\n`
                            });

                            const gitResult = await memoryManager.remember(fact);

                            webviewView.webview.postMessage({
                                type: "token",
                                payload: `\n✅ **Memory saved!**\n💾 ${gitResult}`
                            });
                        } catch (err) {
                            webviewView.webview.postMessage({
                                type: "token",
                                payload: `\n\n❌ Error: ${(err as Error).message}`
                            });
                        }
                    }
                    webviewView.webview.postMessage({
                        type: "complete"
                    });
                    return;
                }

                const providerManager =
                    new ProviderManager(apiKey, providerType, selectedModel);

                const orchestrator =
                    new AIOrchestrator(
                        providerManager
                    );

                await orchestrator.handleChat(
                    message.payload.messages,
                    {
                        onToken: (token) => {

                            webviewView.webview.postMessage({
                                type: "token",
                                payload: token,
                            });

                        },

                        onComplete: (metrics) => {

                            webviewView.webview.postMessage({
                                type: "done",
                                payload: metrics,
                            });

                        },

                        onError: (error) => {

                            webviewView.webview.postMessage({
                                type: "error",
                                payload: error.message,
                            });

                        },
                    }
                );
            }
        );

        // webviewView.webview.onDidReceiveMessage(
        //     async (message) => {
        //         console.log("Received:");
        //         console.log(message);
        //         if (message.type !== "chat") {
        //             return;
        //         }

        //         if (!message.payload?.messages?.length) {
        //             vscode.window.showErrorMessage(
        //                 "No messages provided"
        //             );

        //             return;
        //         }

        //         console.log("message ", message);
        //         const apiKey = await this.context.secrets.get("anthropic-api-key");
        //         console.log("Apikey ", apiKey);
        //         if (!apiKey) {
        //             vscode.window.showErrorMessage("Missing Anthropic API Key");
        //             return;
        //         }

        //         const providerManager = new ProviderManager(apiKey);
        //         const orchestrator = new AIOrchestrator(providerManager);

        //         if (message.type === "save-chat") {
        //             await this.context.workspaceState.update(
        //                 "chat-history",
        //                 message.payload
        //             );

        //             return;
        //         }

        //         console.log(message.payload),
        //             console.log(message.payload.messages),


        //             await orchestrator.handleChat(
        //                 message.payload.messages,

        //                 {
        //                     onToken: (token) => {
        //                         webviewView.webview.postMessage({
        //                             type: "token",
        //                             payload: token,
        //                         });
        //                     },

        //                     onComplete: () => {
        //                         webviewView.webview.postMessage({
        //                             type: "done",
        //                         });
        //                     },

        //                     onError: (error) => {
        //                         webviewView.webview.postMessage({
        //                             type: "error",
        //                             payload: error.message,
        //                         });
        //                     },
        //                 }
        //             );
        //     }
        // );

        webviewView.webview.html = this.getHtml(webviewView.webview);
    }

    private getHtml(webview: vscode.Webview) {
        const webviewPath = vscode.Uri.joinPath(
            this.extensionUri,
            "webview-ui",
            "dist"
        );

        const indexPath = vscode.Uri.joinPath(
            webviewPath,
            "index.html"
        );

        let html = require("fs").readFileSync(
            indexPath.fsPath,
            "utf-8"
        );


        const baseUri = webview.asWebviewUri(
            webviewPath
        );

        html = html.replace(
            /(src|href)=\"(.*?)"/g,
            (_match: string, type: string, path: string) => {
                return `${type}=\"${baseUri}/${path}\"`
            }
        );

        return html;
    }

    private async getAPIKey(name: string): Promise<string | undefined> {
        try {
            const val = await this.context.secrets.get(name);
            if (val) return val;
        } catch (e) {
            console.warn(`[APIKey] secrets.get failed:`, e);
        }

        const valState = this.context.globalState.get<string>(name);
        if (valState) return valState;

        const envVar = name === "openai-api-key" ? "OPENAI_API_KEY" : "ANTHROPIC_API_KEY";
        if (process.env[envVar]) return process.env[envVar];

        return undefined;
    }

    private async storeAPIKey(name: string, value: string): Promise<void> {
        try {
            await this.context.secrets.store(name, value);
        } catch (e) {
            console.warn(`[APIKey] secrets.store failed:`, e);
        }
        await this.context.globalState.update(name, value);
    }

    private async deleteAPIKey(name: string): Promise<void> {
        try {
            await this.context.secrets.delete(name);
        } catch (e) {
            console.warn(`[APIKey] secrets.delete failed:`, e);
        }
        await this.context.globalState.update(name, undefined);
    }
}