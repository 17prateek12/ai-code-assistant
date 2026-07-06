import * as vscode from "vscode";
import { AIOrchestrator } from "../core/orchestrator";
import { ProviderManager } from "../providers/providerManager";
import { CodebaseScanner } from "../workflows/codebaseScanner";
import { IncrementalReviewer } from "../workflows/incrementalReviewer";
import { GitAgentMemoryManager } from "../workflows/gitagentMemory";
import { DiagnosticFixer } from "../workflows/diagnosticFixer";
import { SymbolExplainer } from "../workflows/symbolExplainer";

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

                    const history =
                        this.context.workspaceState.get(
                            "chat-history",
                            []
                        );

                    webviewView.webview.postMessage({
                        type: "load-chat",
                        payload: history,
                    });

                    return;
                }

                // =========================
                // SAVE CHAT
                // =========================

                if (message.type === "save-chat") {

                    await this.context.workspaceState.update(
                        "chat-history",
                        message.payload
                    );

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

                const apiKey =
                    await this.context.secrets.get(
                        "anthropic-api-key"
                    );

                if (!apiKey) {

                    vscode.window.showErrorMessage(
                        "Missing Anthropic API Key"
                    );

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
                    new ProviderManager(apiKey);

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

                        onComplete: () => {

                            webviewView.webview.postMessage({
                                type: "done",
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
}