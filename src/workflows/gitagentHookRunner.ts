import * as vscode from 'vscode';
import { exec } from 'child_process';
import * as util from 'util';
import { GitAgentLoader } from './gitagentLoader';

const execPromise = util.promisify(exec);

export class GitAgentHookRunner {
    private static getWorkspaceRoot(): string | null {
        return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || null;
    }

    public static async runPreCommitHook(): Promise<{ success: boolean; output: string }> {
        const loader = GitAgentLoader.getInstance();
        loader.loadWorkspaceConfig();
        const config = loader.getConfig();
        const command = config?.hooks_pre_commit;
        if (!command) {
            return { success: true, output: "" };
        }

        const root = this.getWorkspaceRoot();
        if (!root) {
            return { success: true, output: "" };
        }

        console.log(`[HookRunner] Executing pre-commit hook: "${command}"`);
        try {
            const { stdout, stderr } = await execPromise(command, { cwd: root });
            return { success: true, output: stdout + stderr };
        } catch (err: any) {
            console.error(`[HookRunner] Pre-commit hook failed:`, err);
            return { success: false, output: err.stdout + err.stderr || err.message || "" };
        }
    }

    public static async runPostCommitHook(): Promise<void> {
        const loader = GitAgentLoader.getInstance();
        loader.loadWorkspaceConfig();
        const config = loader.getConfig();
        const command = config?.hooks_post_commit;
        if (!command) return;

        const root = this.getWorkspaceRoot();
        if (!root) return;

        console.log(`[HookRunner] Executing post-commit hook: "${command}"`);
        try {
            await execPromise(command, { cwd: root });
        } catch (err) {
            console.error(`[HookRunner] Post-commit hook failed:`, err);
        }
    }
}
