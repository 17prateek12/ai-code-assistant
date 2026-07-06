import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

export interface GitAgentConfig {
    model?: string;
    temperature?: number;
    rules?: string[];
    hooks_pre_commit?: string;
    hooks_post_commit?: string;
}

export class GitAgentLoader {
    private static instance: GitAgentLoader | null = null;
    private config: GitAgentConfig | null = null;
    private soul: string = "";
    private rules: string = "";

    private constructor() {}

    public static getInstance(): GitAgentLoader {
        if (!GitAgentLoader.instance) {
            GitAgentLoader.instance = new GitAgentLoader();
        }
        return GitAgentLoader.instance;
    }

    private getWorkspaceRoot(): string | null {
        return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || null;
    }

    public loadWorkspaceConfig() {
        const root = this.getWorkspaceRoot();
        if (!root) return;

        // 1. Load agent.yaml
        const yamlPath = path.join(root, "agent.yaml");
        if (fs.existsSync(yamlPath)) {
            try {
                const content = fs.readFileSync(yamlPath, "utf-8");
                this.config = this.parseYaml(content);
            } catch (err) {
                console.error("[GitAgentLoader] Failed to parse agent.yaml:", err);
            }
        } else {
            this.config = null;
        }

        // 2. Load SOUL.md
        const soulPath = path.join(root, "SOUL.md");
        if (fs.existsSync(soulPath)) {
            try {
                this.soul = fs.readFileSync(soulPath, "utf-8").trim();
            } catch (err) {
                console.error("[GitAgentLoader] Failed to read SOUL.md:", err);
            }
        } else {
            this.soul = "";
        }

        // 3. Load RULES.md
        const rulesPath = path.join(root, "RULES.md");
        if (fs.existsSync(rulesPath)) {
            try {
                this.rules = fs.readFileSync(rulesPath, "utf-8").trim();
            } catch (err) {
                console.error("[GitAgentLoader] Failed to read RULES.md:", err);
            }
        } else {
            this.rules = "";
        }
    }

    public getConfig(): GitAgentConfig | null {
        return this.config;
    }

    public getSoul(): string {
        return this.soul;
    }

    public getRules(): string {
        return this.rules;
    }

    private parseYaml(content: string): any {
        const lines = content.split(/\r?\n/);
        const result: any = {};
        let currentKey: string | null = null;

        for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith("#")) continue;

            if (trimmed.startsWith("-")) {
                if (currentKey) {
                    if (!Array.isArray(result[currentKey])) {
                        result[currentKey] = [];
                    }
                    const val = trimmed.slice(1).trim().replace(/^['"]|['"]$/g, "");
                    result[currentKey].push(val);
                }
            } else {
                const colonIdx = trimmed.indexOf(":");
                if (colonIdx !== -1) {
                    const key = trimmed.slice(0, colonIdx).trim();
                    const val = trimmed.slice(colonIdx + 1).trim().replace(/^['"]|['"]$/g, "");
                    currentKey = key;
                    if (val) {
                        if (!isNaN(Number(val))) {
                            result[key] = Number(val);
                        } else if (val === "true") {
                            result[key] = true;
                        } else if (val === "false") {
                            result[key] = false;
                        } else {
                            result[key] = val;
                        }
                    }
                }
            }
        }
        return result;
    }
}
