/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import * as azdata from 'azdata';
import { format } from 'sql-formatter';
import { PostgresDataProvider } from './postgresqlProvider';

export function activate(context: vscode.ExtensionContext): void {
	const provider = new PostgresDataProvider();

	context.subscriptions.push(
		azdata.dataprotocol.registerConnectionProvider(provider),
		azdata.dataprotocol.registerQueryProvider(provider),
		azdata.dataprotocol.registerObjectExplorerProvider(provider),
		azdata.dataprotocol.registerMetadataProvider(provider),
		vscode.commands.registerCommand('postgresql.formatSql', async () => {
			const editor = vscode.window.activeTextEditor;
			if (!editor) {
				return;
			}
			const selection = editor.selection;
			const text = selection.isEmpty ? editor.document.getText() : editor.document.getText(selection);
			const formatted = format(text, { language: 'postgresql' });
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
		})
	);
}

export function deactivate(): void {
	// Connections are cleaned up on disconnect/dispose.
}
