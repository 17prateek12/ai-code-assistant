import * as vscode from 'vscode';
import { AISidebarProvider } from './sidebar/AISidebarProvider';
import { RepositoryIndexService } from './context/repositoryIndexService';
import { InlineEditController } from './editor/inlineEditController';
import { InlineCompletionProvider } from './editor/inlineCompletionProvider';

export async function activate(context: vscode.ExtensionContext) {
	
	const indexService = RepositoryIndexService.getInstance();
	indexService.initialize(context).catch((err) => {
		console.error("RepositoryIndexService initialization failed:", err);
	});

	// Register ghost-text inline completions provider
	const inlineCompletionProvider = new InlineCompletionProvider(context);
	const completionDisposable = vscode.languages.registerInlineCompletionItemProvider(
		[
			{ scheme: 'file', language: 'typescript' },
			{ scheme: 'file', language: 'javascript' },
			{ scheme: 'file', language: 'typescriptreact' },
			{ scheme: 'file', language: 'javascriptreact' },
			{ scheme: 'untitled', language: 'typescript' },
			{ scheme: 'untitled', language: 'javascript' },
			{ scheme: 'untitled', language: 'typescriptreact' },
			{ scheme: 'untitled', language: 'javascriptreact' }
		],
		inlineCompletionProvider
	);
	context.subscriptions.push(completionDisposable);

	const setApiKeyCommand = vscode.commands.registerCommand(
		"hybrid-ai-assistant.setApiKey",
		async () => {
			const key = await vscode.window.showInputBox({
				prompt: "Enter the Anthropic API Key",
				password: true,
			});
			if (!key) return;
			await context.secrets.store(
				"anthropic-api-key",
				key
			);

			vscode.window.showInformationMessage(
				"API Key Saved"
			);
		}
	);

	const deleteApiKeyCommand = vscode.commands.registerCommand(
		"hybrid-ai-assistant.deleteApiKey",
		async () => {
			await context.secrets.delete(
				"anthropic-api-key"
			);

			vscode.window.showInformationMessage(
				"API Key Deleted"
			);
		}
	);

	console.log('Congratulations, your extension "hybrid-ai-assistant" is now active!');
	const provider = new AISidebarProvider(context.extensionUri, context);

	const inlineEditController = new InlineEditController(context);
	const inlineEditCommand = vscode.commands.registerCommand(
		"hybrid-ai-assistant.inlineEdit",
		async () => {
			const editor = vscode.window.activeTextEditor;
			if (!editor) {
				vscode.window.showErrorMessage("No active text editor open.");
				return;
			}
			await inlineEditController.triggerInlineEdit(editor);
		}
	);

	const acceptInlineEditCommand = vscode.commands.registerCommand(
		"hybrid-ai-assistant.acceptInlineEdit",
		async () => {
			await inlineEditController.accept();
		}
	);

	const rejectInlineEditCommand = vscode.commands.registerCommand(
		"hybrid-ai-assistant.rejectInlineEdit",
		async () => {
			await inlineEditController.reject();
		}
	);

	const disposable = vscode.commands.registerCommand('hybrid-ai-assistant.helloWorld', () => {
		vscode.window.showInformationMessage('Hello World from hybrid-ai-assistant!');

	});

	context.subscriptions.push(
		disposable,
		setApiKeyCommand,
		deleteApiKeyCommand,
		inlineEditCommand,
		acceptInlineEditCommand,
		rejectInlineEditCommand,
		vscode.window.registerWebviewViewProvider(
			AISidebarProvider.viewType,
			provider
		)
	);
}

// This method is called when your extension is deactivated
export function deactivate() {
	RepositoryIndexService.getInstance().dispose();
}
