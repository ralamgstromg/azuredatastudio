/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import * as crypto from 'crypto';
import { AiProviderId, ChatMessage, getProviderConfig, PROVIDER_LABELS, sendChatRequest } from './providers';

const SYSTEM_PROMPT = 'You are an expert database and software engineering AI assistant inside Azure Data Studio. Support SQL Server, PostgreSQL, MySQL, DuckDB, and SQLite. Respond concisely with accurate SQL and code.';

export class AiAgentsChatViewProvider implements vscode.WebviewViewProvider {
	public static readonly viewType = 'aiAgents.chatView';

	private view?: vscode.WebviewView;
	private history: ChatMessage[] = [{ role: 'system', content: SYSTEM_PROMPT }];
	private activeProvider: AiProviderId;

	constructor(private readonly context: vscode.ExtensionContext) {
		this.activeProvider = vscode.workspace.getConfiguration('aiAgents').get<AiProviderId>('defaultProvider') || 'claude';
	}

	public resolveWebviewView(webviewView: vscode.WebviewView): void {
		this.view = webviewView;
		webviewView.webview.options = { enableScripts: true };
		webviewView.webview.html = this.getHtml(webviewView.webview);

		webviewView.webview.onDidReceiveMessage(async (msg: { type: string; text?: string; provider?: AiProviderId; includeEditor?: boolean }) => {
			switch (msg.type) {
				case 'setProvider':
					if (msg.provider) {
						this.activeProvider = msg.provider;
					}
					break;
				case 'configureKey':
					await vscode.commands.executeCommand('aiAgents.configureApiKey');
					break;
				case 'launchCli':
					if (msg.provider === 'claude') {
						await vscode.commands.executeCommand('aiAgents.launchClaude');
					} else if (msg.provider === 'antigravity') {
						await vscode.commands.executeCommand('aiAgents.launchAntigravity');
					} else if (msg.provider === 'codex') {
						await vscode.commands.executeCommand('aiAgents.launchCodex');
					} else {
						await vscode.commands.executeCommand('aiAgents.launchCustomCli');
					}
					break;
				case 'clear':
					this.history = [{ role: 'system', content: SYSTEM_PROMPT }];
					break;
				case 'insert':
					if (msg.text) {
						const editor = vscode.window.activeTextEditor;
						if (editor) {
							await editor.edit(b => b.insert(editor.selection.active, msg.text!));
						}
					}
					break;
				case 'send':
					if (msg.text) {
						await this.handlePrompt(msg.text, Boolean(msg.includeEditor));
					}
					break;
			}
		});
	}

	public async sendPromptFromCommand(prompt: string, sqlContext?: string): Promise<void> {
		await vscode.commands.executeCommand('aiAgents.chatView.focus');
		const fullPrompt = sqlContext ? `${prompt}\n\n\`\`\`sql\n${sqlContext}\n\`\`\`` : prompt;
		this.postMessage({ type: 'userMessage', text: fullPrompt });
		await this.handlePrompt(fullPrompt, false);
	}

	private async handlePrompt(text: string, includeEditor: boolean): Promise<void> {
		let content = text;
		if (includeEditor) {
			const editor = vscode.window.activeTextEditor;
			if (editor) {
				const selected = editor.selection.isEmpty ? editor.document.getText() : editor.document.getText(editor.selection);
				if (selected.trim()) {
					content = `${text}\n\n\`\`\`${editor.document.languageId}\n${selected}\n\`\`\``;
				}
			}
		}

		this.history.push({ role: 'user', content });
		this.postMessage({ type: 'loading', value: true });
		try {
			const config = await getProviderConfig(this.context, this.activeProvider);
			const reply = await sendChatRequest(config, this.history);
			this.history.push({ role: 'assistant', content: reply });
			this.postMessage({ type: 'assistantMessage', text: reply, provider: PROVIDER_LABELS[config.id] });
		} catch (err) {
			this.postMessage({ type: 'error', text: err instanceof Error ? err.message : String(err) });
		} finally {
			this.postMessage({ type: 'loading', value: false });
		}
	}

	private postMessage(message: unknown): void {
		this.view?.webview.postMessage(message);
	}

	private getHtml(_webview: vscode.Webview): string {
		const nonce = crypto.randomBytes(16).toString('base64');
		const csp = `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';`;
		const options = (Object.keys(PROVIDER_LABELS) as AiProviderId[])
			.map(id => `<option value="${id}" ${id === this.activeProvider ? 'selected' : ''}>${PROVIDER_LABELS[id]}</option>`)
			.join('');

		return `<!DOCTYPE html>
<html lang="es">
<head>
	<meta charset="UTF-8" />
	<meta http-equiv="Content-Security-Policy" content="${csp}" />
	<meta name="viewport" content="width=device-width, initial-scale=1.0" />
	<style nonce="${nonce}">
		body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); padding: 10px; margin: 0; display: flex; flex-direction: column; height: 100vh; box-sizing: border-box; }
		.row { display: flex; gap: 6px; margin-bottom: 8px; flex-wrap: wrap; align-items: center; }
		select, button, textarea { background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, #555); border-radius: 4px; padding: 5px 8px; font-family: inherit; font-size: 12px; }
		button { cursor: pointer; background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; }
		button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
		#messages { flex: 1; overflow-y: auto; border: 1px solid var(--vscode-panel-border, #333); border-radius: 4px; padding: 8px; margin-bottom: 8px; }
		.msg { margin-bottom: 10px; padding: 6px 8px; border-radius: 4px; white-space: pre-wrap; word-break: break-word; font-size: 12px; }
		.user { background: var(--vscode-editor-selectionBackground); }
		.assistant { background: var(--vscode-textBlockQuote-background); }
		.error { color: var(--vscode-errorForeground); border: 1px solid var(--vscode-errorForeground); }
		.meta { font-size: 10px; opacity: 0.75; margin-bottom: 4px; }
		textarea { width: 100%; box-sizing: border-box; min-height: 60px; resize: vertical; margin-bottom: 6px; }
		.cli-bar button { font-size: 11px; padding: 3px 6px; }
	</style>
</head>
<body>
	<div class="row">
		<select id="provider">${options}</select>
		<button id="cfgKey" class="secondary" title="API Key">Key</button>
		<button id="clear" class="secondary">Limpiar</button>
	</div>
	<div class="row cli-bar">
		<button class="secondary" data-cli="claude">Claude CLI</button>
		<button class="secondary" data-cli="antigravity">Antigravity CLI</button>
		<button class="secondary" data-cli="codex">Codex CLI</button>
	</div>
	<div id="messages"></div>
	<label style="font-size:11px;margin-bottom:4px;">
		<input type="checkbox" id="includeEditor" checked /> Incluir SQL/codigo seleccionado del editor
	</label>
	<textarea id="prompt" placeholder="Pregunta sobre SQL Server, PostgreSQL, MySQL, DuckDB o SQLite..."></textarea>
	<button id="send">Enviar</button>
	<script nonce="${nonce}">
		const vscode = acquireVsCodeApi();
		const messagesEl = document.getElementById('messages');
		const providerEl = document.getElementById('provider');
		const promptEl = document.getElementById('prompt');
		const sendEl = document.getElementById('send');
		const includeEditorEl = document.getElementById('includeEditor');

		function addMessage(cls, meta, text, allowInsert) {
			const div = document.createElement('div');
			div.className = 'msg ' + cls;
			if (meta) {
				const m = document.createElement('div');
				m.className = 'meta';
				m.textContent = meta;
				div.appendChild(m);
			}
			const body = document.createElement('div');
			body.textContent = text;
			div.appendChild(body);
			if (allowInsert) {
				const ins = document.createElement('button');
				ins.className = 'secondary';
				ins.style.marginTop = '6px';
				ins.textContent = 'Insertar en editor';
				ins.addEventListener('click', () => vscode.postMessage({ type: 'insert', text }));
				div.appendChild(ins);
			}
			messagesEl.appendChild(div);
			messagesEl.scrollTop = messagesEl.scrollHeight;
		}

		providerEl.addEventListener('change', () => {
			vscode.postMessage({ type: 'setProvider', provider: providerEl.value });
		});
		document.getElementById('cfgKey').addEventListener('click', () => vscode.postMessage({ type: 'configureKey' }));
		document.getElementById('clear').addEventListener('click', () => {
			messagesEl.textContent = '';
			vscode.postMessage({ type: 'clear' });
		});
		for (const btn of document.querySelectorAll('[data-cli]')) {
			btn.addEventListener('click', () => vscode.postMessage({ type: 'launchCli', provider: btn.getAttribute('data-cli') }));
		}
		function submit() {
			const text = promptEl.value.trim();
			if (!text) return;
			addMessage('user', 'Tu', text, false);
			vscode.postMessage({ type: 'send', text, includeEditor: includeEditorEl.checked });
			promptEl.value = '';
		}
		sendEl.addEventListener('click', submit);
		promptEl.addEventListener('keydown', e => {
			if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit();
		});

		window.addEventListener('message', event => {
			const msg = event.data;
			if (msg.type === 'userMessage') addMessage('user', 'Tu', msg.text, false);
			else if (msg.type === 'assistantMessage') addMessage('assistant', msg.provider || 'AI Agent', msg.text, true);
			else if (msg.type === 'error') addMessage('error', 'Error', msg.text, false);
			else if (msg.type === 'loading') sendEl.disabled = Boolean(msg.value);
		});
	</script>
</body>
</html>`;
	}
}
