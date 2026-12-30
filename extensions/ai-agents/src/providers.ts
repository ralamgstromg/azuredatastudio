/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';

export type AiProviderId = 'claude' | 'antigravity' | 'codex' | 'ollama' | 'custom';

export interface ChatMessage {
	role: 'user' | 'assistant' | 'system';
	content: string;
}

export interface ProviderConfig {
	id: AiProviderId;
	model: string;
	endpoint: string;
	apiKey?: string;
}

const DEFAULT_ENDPOINTS: Record<AiProviderId, string> = {
	claude: 'https://api.anthropic.com/v1/messages',
	antigravity: 'https://generativelanguage.googleapis.com/v1beta',
	codex: 'https://api.openai.com/v1/chat/completions',
	ollama: 'http://localhost:11434/v1/chat/completions',
	custom: ''
};

const DEFAULT_MODELS: Record<AiProviderId, string> = {
	claude: 'claude-sonnet-4-20250514',
	antigravity: 'gemini-2.5-pro',
	codex: 'codex-mini-latest',
	ollama: 'qwen2.5-coder:latest',
	custom: ''
};

export const PROVIDER_LABELS: Record<AiProviderId, string> = {
	claude: 'Claude (Anthropic)',
	antigravity: 'Antigravity (Gemini)',
	codex: 'Codex (OpenAI)',
	ollama: 'Ollama (Local)',
	custom: 'Custom OpenAI-Compatible'
};

export function validateEndpointUrl(rawUrl: string): string {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		throw new Error(`Endpoint URL invalida: ${rawUrl}`);
	}
	const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '::1';
	if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLocal)) {
		return parsed.toString();
	}
	throw new Error(`Por seguridad solo se permite HTTPS (o HTTP hacia localhost/127.0.0.1): ${rawUrl}`);
}

export async function getProviderConfig(context: vscode.ExtensionContext, providerId?: AiProviderId): Promise<ProviderConfig> {
	const cfg = vscode.workspace.getConfiguration('aiAgents');
	const id = providerId ?? (cfg.get<AiProviderId>('defaultProvider') || 'claude');
	const model = cfg.get<string>(`${id}.model`) || DEFAULT_MODELS[id];
	const endpoint = cfg.get<string>(`${id}.endpoint`) || DEFAULT_ENDPOINTS[id];
	const apiKey = await context.secrets.get(`aiAgents.apiKey.${id}`);
	return { id, model, endpoint, apiKey };
}

export async function sendChatRequest(config: ProviderConfig, messages: ChatMessage[]): Promise<string> {
	if (!config.endpoint) {
		throw new Error(`Configura el endpoint para el proveedor "${config.id}" en Settings (aiAgents.${config.id}.endpoint).`);
	}
	if (!config.model) {
		throw new Error(`Configura el modelo para el proveedor "${config.id}" en Settings (aiAgents.${config.id}.model).`);
	}
	const endpoint = validateEndpointUrl(config.endpoint);

	if (config.id === 'claude') {
		if (!config.apiKey) {
			throw new Error('API key de Claude no configurada. Ejecuta "AI Agents: Configure Provider API Key".');
		}
		const systemMsg = messages.find(m => m.role === 'system')?.content;
		const body: Record<string, unknown> = {
			model: config.model,
			max_tokens: 4096,
			messages: messages.filter(m => m.role !== 'system').map(m => ({ role: m.role, content: m.content }))
		};
		if (systemMsg) {
			body['system'] = systemMsg;
		}
		const res = await fetch(endpoint, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-api-key': config.apiKey,
				'anthropic-version': '2023-06-01'
			},
			body: JSON.stringify(body)
		});
		if (!res.ok) {
			throw new Error(`Claude API HTTP ${res.status}: ${await res.text()}`);
		}
		const data = await res.json() as { content?: Array<{ type: string; text?: string }> };
		return (data.content || []).filter(c => c.type === 'text' && c.text).map(c => c.text).join('\n');
	}

	if (config.id === 'antigravity') {
		if (!config.apiKey) {
			throw new Error('API key de Antigravity/Gemini no configurada. Ejecuta "AI Agents: Configure Provider API Key".');
		}
		const base = endpoint.replace(/\/+$/, '');
		const url = `${base}/models/${encodeURIComponent(config.model)}:generateContent`;
		const systemMsg = messages.find(m => m.role === 'system')?.content;
		const body: Record<string, unknown> = {
			contents: messages
				.filter(m => m.role !== 'system')
				.map(m => ({
					role: m.role === 'assistant' ? 'model' : 'user',
					parts: [{ text: m.content }]
				}))
		};
		if (systemMsg) {
			body['systemInstruction'] = { parts: [{ text: systemMsg }] };
		}
		const res = await fetch(url, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				'x-goog-api-key': config.apiKey
			},
			body: JSON.stringify(body)
		});
		if (!res.ok) {
			throw new Error(`Antigravity/Gemini API HTTP ${res.status}: ${await res.text()}`);
		}
		const data = await res.json() as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
		return (data.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('\n');
	}

	// OpenAI-compatible (Codex, Ollama, Custom)
	const headers: Record<string, string> = { 'content-type': 'application/json' };
	if (config.apiKey) {
		headers['authorization'] = `Bearer ${config.apiKey}`;
	} else if (config.id === 'codex') {
		throw new Error('API key de Codex/OpenAI no configurada. Ejecuta "AI Agents: Configure Provider API Key".');
	}
	const res = await fetch(endpoint, {
		method: 'POST',
		headers,
		body: JSON.stringify({
			model: config.model,
			messages: messages.map(m => ({ role: m.role, content: m.content }))
		})
	});
	if (!res.ok) {
		throw new Error(`${PROVIDER_LABELS[config.id]} HTTP ${res.status}: ${await res.text()}`);
	}
	const data = await res.json() as { choices?: Array<{ message?: { content?: string } }> };
	return data.choices?.[0]?.message?.content ?? '';
}
