/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import * as azdata from 'azdata';
import { format } from 'sql-formatter';
import { DuckDBDataProvider } from './duckdbProvider';

export function activate(context: vscode.ExtensionContext): void {
	const provider = new DuckDBDataProvider();

	context.subscriptions.push(
		azdata.dataprotocol.registerConnectionProvider(provider),
		azdata.dataprotocol.registerQueryProvider(provider),
		azdata.dataprotocol.registerObjectExplorerProvider(provider),
		azdata.dataprotocol.registerMetadataProvider(provider),
		vscode.commands.registerCommand('duckdb.formatSql', async () => {
			const editor = vscode.window.activeTextEditor;
			if (!editor) {
				return;
			}
			const selection = editor.selection;
			const text = selection.isEmpty ? editor.document.getText() : editor.document.getText(selection);
			const formatted = format(text, { language: 'duckdb' });
			await editor.edit(editBuilder => {
				if (selection.isEmpty) {
					const fullRange = new vscode.Range(
						editor.document.positionAt(0),
						editor.document.positionAt(text.length)
					);
					editBuilder.replace(fullRange, formatted);
				} else {
					editBuilder.replace(selection, formatted);
				}
			});
		}),
		vscode.commands.registerCommand('duckdb.openInMemory', async () => {
			const doc = await vscode.workspace.openTextDocument({
				language: 'sql',
				content: '-- DuckDB in-memory session\nSELECT 1 AS hello, current_timestamp AS now;\n'
			});
			await vscode.window.showTextDocument(doc);
		})
	);
}

export function deactivate(): void {
	// Connections are cleaned up on disconnect/dispose.
}
