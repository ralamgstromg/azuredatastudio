/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { AiAgentsChatViewProvider } from './chatViewProvider';
import { AiProviderId, PROVIDER_LABELS } from './providers';

function getSelectedOrDocumentText(): string {
	const editor = vscode.window.activeTextEditor;
	if (!editor) {
		return '';
	}
	return editor.selection.isEmpty ? editor.document.getText() : editor.document.getText(editor.selection);
}

function launchTerminalCli(name: string, configKey: string, fallback: string): void {
	const cmd = vscode.workspace.getConfiguration('aiAgents').get<string>(configKey) || fallback;
	if (!cmd.trim()) {
		vscode.window.showWarningMessage(`Configura aiAgents.${configKey} en Settings antes de lanzar ${name}.`);
		return;
	}
	const terminal = vscode.window.createTerminal({ name });
	terminal.show();
	terminal.sendText(cmd);
}

async function pickProvider(): Promise<AiProviderId | undefined> {
	const items = (Object.keys(PROVIDER_LABELS) as AiProviderId[]).map(id => ({
		label: PROVIDER_LABELS[id],
		id
	}));
	const picked = await vscode.window.showQuickPick(items, { placeHolder: 'Selecciona el proveedor de IA' });
	return picked?.id;
}

export function activate(context: vscode.ExtensionContext): void {
	const chatProvider = new AiAgentsChatViewProvider(context);

	context.subscriptions.push(
		vscode.window.registerWebviewViewProvider(AiAgentsChatViewProvider.viewType, chatProvider),
		vscode.commands.registerCommand('aiAgents.openChat', async () => {
			await vscode.commands.executeCommand('aiAgents.chatView.focus');
		}),
		vscode.commands.registerCommand('aiAgents.configureApiKey', async () => {
			const id = await pickProvider();
			if (!id) {
				return;
			}
			const key = await vscode.window.showInputBox({
				prompt: `API Key para ${PROVIDER_LABELS[id]} (guardada en SecretStorage local)`,
				password: true,
				ignoreFocusOut: true
			});
			if (key !== undefined) {
				await context.secrets.store(`aiAgents.apiKey.${id}`, key.trim());
				vscode.window.showInformationMessage(`API Key guardada para ${PROVIDER_LABELS[id]}.`);
			}
		}),
		vscode.commands.registerCommand('aiAgents.clearApiKey', async () => {
			const id = await pickProvider();
			if (!id) {
				return;
			}
			await context.secrets.delete(`aiAgents.apiKey.${id}`);
			vscode.window.showInformationMessage(`API Key eliminada para ${PROVIDER_LABELS[id]}.`);
		}),
		vscode.commands.registerCommand('aiAgents.launchClaude', () => launchTerminalCli('Claude Code', 'cli.claudeCommand', 'claude')),
		vscode.commands.registerCommand('aiAgents.launchAntigravity', () => launchTerminalCli('Antigravity', 'cli.antigravityCommand', 'agy')),
		vscode.commands.registerCommand('aiAgents.launchCodex', () => launchTerminalCli('Codex CLI', 'cli.codexCommand', 'codex')),
		vscode.commands.registerCommand('aiAgents.launchCustomCli', () => launchTerminalCli('AI Agent CLI', 'cli.customCommand', '')),
		vscode.commands.registerCommand('aiAgents.explainSql', async () => {
			const sql = getSelectedOrDocumentText();
			if (!sql.trim()) {
				vscode.window.showWarningMessage('Abre o selecciona una consulta SQL primero.');
				return;
			}
			await chatProvider.sendPromptFromCommand('Explica claramente que hace esta consulta SQL:', sql);
		}),
		vscode.commands.registerCommand('aiAgents.optimizeSql', async () => {
			const sql = getSelectedOrDocumentText();
			if (!sql.trim()) {
				vscode.window.showWarningMessage('Abre o selecciona una consulta SQL primero.');
				return;
			}
			await chatProvider.sendPromptFromCommand('Sugiere optimizaciones de rendimiento e indices para esta consulta SQL:', sql);
		}),
		vscode.commands.registerCommand('aiAgents.fixSql', async () => {
			const sql = getSelectedOrDocumentText();
			if (!sql.trim()) {
				vscode.window.showWarningMessage('Abre o selecciona una consulta SQL primero.');
				return;
			}
			await chatProvider.sendPromptFromCommand('Identifica y corrige errores de sintaxis o logica en esta consulta SQL:', sql);
		}),
		vscode.commands.registerCommand('aiAgents.generateSql', async () => {
			const request = await vscode.window.showInputBox({
				prompt: 'Describe la consulta SQL que necesitas generar',
				placeHolder: 'Ej: Top 10 clientes por ventas del ultimo trimestre en PostgreSQL'
			});
			if (request) {
				await chatProvider.sendPromptFromCommand(`Genera la consulta SQL para: ${request}`);
			}
		})
	);
}

export function deactivate(): void {
	// Zero telemetry, no persistent background handles.
}
