/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import * as azdata from 'azdata';
import * as crypto from 'crypto';
import Database = require('better-sqlite3');

const PROVIDER_ID = 'SQLITE';

interface ActiveConnection {
	connectionId: string;
	db: Database.Database;
	info: azdata.ConnectionInfo;
	dbPath: string;
}

interface QueryResultCache {
	columnInfo: azdata.IDbColumn[];
	rows: azdata.DbCellValue[][];
}

function toCellValue(value: unknown): azdata.DbCellValue {
	if (value === null || value === undefined) {
		return { displayValue: 'NULL', isNull: true, invariantCultureDisplayValue: 'NULL' };
	}
	if (Buffer.isBuffer(value)) {
		const hex = `0x${value.toString('hex')}`;
		return { displayValue: hex, isNull: false, invariantCultureDisplayValue: hex };
	}
	const str = typeof value === 'object' ? JSON.stringify(value) : String(value);
	return { displayValue: str, isNull: false, invariantCultureDisplayValue: str };
}

function quoteLiteral(value: string): string {
	return `'${value.replace(/'/g, "''")}'`;
}

function quoteIdent(ident: string): string {
	return `"${ident.replace(/"/g, '""')}"`;
}

function makeDbColumn(columnName: string, dataTypeName: string, allowDBNull = true): azdata.IDbColumn {
	return {
		allowDBNull,
		baseCatalogName: '',
		baseColumnName: columnName,
		baseSchemaName: '',
		baseServerName: '',
		baseTableName: '',
		columnName,
		dataType: dataTypeName,
		dataTypeName,
		udtAssemblyQualifiedName: ''
	};
}

function makeColumnMetadata(escapedName: string, defaultValue: string, ordinal: number): azdata.ColumnMetadata {
	return {
		hasExtendedProperties: false,
		defaultValue,
		escapedName,
		isComputed: false,
		isDeterministic: false,
		isIdentity: false,
		ordinal,
		isCalculated: false,
		isKey: false,
		isTrustworthyForUniqueness: false
	};
}

// Comments, quoted text and identifiers may contain ";", so they are consumed as single tokens.
const sqlToken = /(?<comment>--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|'(?:[^']|'')*'?|"(?:[^"]|"")*"?|`[^`]*`?|\[[^\]]*\]?|;|[^'"`\[;\-\/]+|[\s\S]/g;

function splitStatements(db: Database.Database, script: string): string[] {
	const statements: string[] = [];
	let sql = '';
	let code = ''; // `sql` without its comments
	const flush = () => {
		if (code.replace(/;/g, '').trim()) {
			statements.push(sql.trim());
		}
		sql = code = '';
	};
	for (const match of script.matchAll(sqlToken)) {
		sql += match[0];
		code += match.groups?.comment ? ' ' : match[0];
		// A trigger body holds its own ";": the statement is only complete at its END.
		if (match[0] === ';' && (!/^\s*create\s+(temp\s+|temporary\s+)?trigger\b/i.test(code) || isCompleteTrigger(db, sql, code))) {
			flush();
		}
	}
	flush();
	return statements;
}

function isCompleteTrigger(db: Database.Database, sql: string, code: string): boolean {
	if (!/\bend\s*;$/i.test(code)) {
		return false;
	}
	try {
		db.prepare(sql);
		return true;
	} catch (err) {
		// "END" may close a CASE expression inside the body. Any other error is reported when the trigger runs.
		return !/incomplete input/i.test(String(err));
	}
}

export class SqliteDataProvider implements
	azdata.ConnectionProvider,
	azdata.QueryProvider,
	azdata.ObjectExplorerProvider,
	azdata.MetadataProvider, azdata.ScriptingProvider {

	public readonly providerId = PROVIDER_ID;

	private readonly connections = new Map<string, ActiveConnection>();
	private readonly sessions = new Map<string, { connInfo: azdata.ConnectionInfo; uri: string }>();
	private readonly queryResults = new Map<string, QueryResultCache[]>();

	private readonly onConnectionCompleteEmitter = new vscode.EventEmitter<azdata.ConnectionInfoSummary>();
	private readonly onIntelliSenseCacheCompleteEmitter = new vscode.EventEmitter<string>();
	private readonly onConnectionChangedEmitter = new vscode.EventEmitter<azdata.ChangedConnectionInfo>();
	private readonly onQueryCompleteEmitter = new vscode.EventEmitter<azdata.QueryExecuteCompleteNotificationResult>();
	private readonly onBatchStartEmitter = new vscode.EventEmitter<azdata.QueryExecuteBatchNotificationParams>();
	private readonly onBatchCompleteEmitter = new vscode.EventEmitter<azdata.QueryExecuteBatchNotificationParams>();
	private readonly onResultSetAvailableEmitter = new vscode.EventEmitter<azdata.QueryExecuteResultSetNotificationParams>();
	private readonly onResultSetUpdatedEmitter = new vscode.EventEmitter<azdata.QueryExecuteResultSetNotificationParams>();
	private readonly onMessageEmitter = new vscode.EventEmitter<azdata.QueryExecuteMessageParams>();
	private readonly onEditSessionReadyEmitter = new vscode.EventEmitter<{ ownerUri: string; success: boolean; message: string }>();
	private readonly onSessionCreatedEmitter = new vscode.EventEmitter<azdata.ObjectExplorerSession>();
	private readonly onSessionDisconnectedEmitter = new vscode.EventEmitter<azdata.ObjectExplorerSession>();
	private readonly onExpandCompletedEmitter = new vscode.EventEmitter<azdata.ObjectExplorerExpandInfo>();

	/** Result of the last statement in `query`. */
	private runSql(db: Database.Database, query: string): azdata.SimpleExecuteResult {
		return this.runStatements(db, query).pop() ?? { rowCount: 0, columnInfo: [], rows: [] };
	}

	/** `prepare` takes a single statement, so run a script one statement at a time. */
	private runStatements(db: Database.Database, query: string): azdata.SimpleExecuteResult[] {
		return splitStatements(db, query).map(sql => this.runStatement(db, sql));
	}

	private runStatement(db: Database.Database, sql: string): azdata.SimpleExecuteResult {
		const stmt = db.prepare(sql);
		if (stmt.reader) {
			const cols = stmt.columns().map(c => makeDbColumn(c.name, c.type || 'unknown', true));
			const rawRows = stmt.all() as Array<Record<string, unknown>>;
			const rows = rawRows.map(row => cols.map(c => toCellValue(row[c.columnName])));
			return { rowCount: rows.length, columnInfo: cols, rows };
		}
		const info = stmt.run();
		return {
			rowCount: 1,
			columnInfo: [
				makeDbColumn('changes', 'integer', false),
				makeDbColumn('lastInsertRowid', 'integer', false)
			],
			rows: [[toCellValue(info.changes), toCellValue(info.lastInsertRowid)]]
		};
	}

	// --- ConnectionProvider ---

	/** `notify` is false for connections ADS does not know about, such as object explorer sessions. */
	public async connect(connectionUri: string, connectionInfo: azdata.ConnectionInfo, notify = true): Promise<boolean> {
		const dbPath = String(connectionInfo.options['server'] || ':memory:');
		const readOnly = String(connectionInfo.options['readOnly'] || 'false') === 'true';

		try {
			const db = new Database(dbPath, { readonly: dbPath !== ':memory:' && readOnly });
			const connectionId = crypto.randomUUID();
			let serverVersion = '';
			try {
				const row = db.prepare('SELECT sqlite_version() AS version').get() as { version?: string } | undefined;
				serverVersion = row?.version ?? '';
			} catch {
				// Ignore version probe errors.
			}

			this.connections.set(connectionUri, { connectionId, db, info: connectionInfo, dbPath });
			if (notify) {
				this.onConnectionCompleteEmitter.fire({
					ownerUri: connectionUri,
					connectionId,
					connectionSummary: { serverName: dbPath, databaseName: 'main', userName: '' },
					serverInfo: {
						serverVersion,
						serverMajorVersion: Number(serverVersion.split('.')[0]) || 3,
						serverMinorVersion: Number(serverVersion.split('.')[1]) || 0,
						serverReleaseVersion: 0,
						engineEditionId: 0,
						serverLevel: '',
						serverEdition: 'SQLite',
						isCloud: false,
						azureVersion: 0,
						osVersion: process.platform,
						options: {}
					}
				});
			}
			if (notify) {
				this.onIntelliSenseCacheCompleteEmitter.fire(connectionUri);
			}
			return true;
		} catch (err) {
			if (notify) {
				this.onConnectionCompleteEmitter.fire({
					ownerUri: connectionUri,
					errorMessage: err instanceof Error ? err.message : String(err),
					connectionSummary: { serverName: dbPath, databaseName: 'main', userName: '' }
				});
			}
			return false;
		}
	}

	public async disconnect(connectionUri: string): Promise<boolean> {
		const active = this.connections.get(connectionUri);
		if (!active) {
			return false;
		}
		this.connections.delete(connectionUri);
		try {
			active.db.close();
		} catch {
			// Ignore close errors.
		}
		return true;
	}

	public async cancelConnect(_connectionUri: string): Promise<boolean> {
		return true;
	}

	public async listDatabases(connectionUri: string): Promise<azdata.ListDatabasesResult> {
		const active = this.connections.get(connectionUri);
		if (!active) {
			return { databaseNames: [] };
		}
		const rows = active.db.prepare('PRAGMA database_list').all() as Array<{ name: string }>;
		return { databaseNames: rows.map(r => r.name) };
	}

	public async changeDatabase(connectionUri: string, newDatabase: string): Promise<boolean> {
		const active = this.connections.get(connectionUri);
		if (!active) {
			return false;
		}
		this.onConnectionChangedEmitter.fire({
			connectionUri,
			connection: { serverName: active.dbPath, databaseName: newDatabase, userName: '' }
		});
		return true;
	}

	public async rebuildIntelliSenseCache(connectionUri: string): Promise<void> {
		this.onIntelliSenseCacheCompleteEmitter.fire(connectionUri);
	}

	public async getConnectionString(connectionUri: string, _includePassword: boolean): Promise<string> {
		const active = this.connections.get(connectionUri);
		return active ? `sqlite://${active.dbPath}` : '';
	}

	public registerOnConnectionComplete(handler: (connSummary: azdata.ConnectionInfoSummary) => any): vscode.Disposable {
		return this.onConnectionCompleteEmitter.event(handler);
	}
	public registerOnIntelliSenseCacheComplete(handler: (connectionUri: string) => any): vscode.Disposable {
		return this.onIntelliSenseCacheCompleteEmitter.event(handler);
	}
	public registerOnConnectionChanged(handler: (changedConnInfo: azdata.ChangedConnectionInfo) => any): vscode.Disposable {
		return this.onConnectionChangedEmitter.event(handler);
	}

	// --- QueryProvider ---

	public async cancelQuery(_ownerUri: string): Promise<azdata.QueryCancelResult> {
		return { messages: '' };
	}

	public async runQuery(ownerUri: string, selection: azdata.ISelectionData | undefined): Promise<void> {
		const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === ownerUri);
		let queryText = '';
		if (doc) {
			// ADS sends no selection when the whole editor is run.
			const range = selection && new vscode.Range(selection.startLine, selection.startColumn, selection.endLine, selection.endColumn);
			queryText = !range || range.isEmpty ? doc.getText() : doc.getText(range);
		}
		await this.runQueryString(ownerUri, queryText);
	}

	public async runQueryStatement(ownerUri: string, line: number, column: number): Promise<void> {
		await this.runQuery(ownerUri, { startLine: line, startColumn: column, endLine: line, endColumn: column });
	}

	public async runQueryString(ownerUri: string, queryString: string): Promise<void> {
		const start = new Date().toISOString();
		const selection: azdata.ISelectionData = { startLine: 0, startColumn: 0, endLine: 0, endColumn: 0 };
		const batchSummary: azdata.BatchSummary = {
			id: 0,
			hasError: false,
			selection,
			resultSetSummaries: [],
			executionStart: start,
			executionEnd: start,
			executionElapsed: '00:00:00.000'
		};
		this.onBatchStartEmitter.fire({ ownerUri, batchSummary });
		try {
			const active = this.connections.get(ownerUri);
			if (!active) {
				throw new Error('No active SQLite connection for this URI.');
			}
			const results = this.runStatements(active.db, queryString);
			const end = new Date().toISOString();
			this.queryResults.set(ownerUri, results.map(r => ({ columnInfo: r.columnInfo, rows: r.rows })));
			batchSummary.executionEnd = end;
			results.forEach((res, id) => {
				const resultSetSummary: azdata.ResultSetSummary = { id, batchId: 0, rowCount: res.rowCount, columnInfo: res.columnInfo, complete: true };
				batchSummary.resultSetSummaries!.push(resultSetSummary);
				this.onResultSetAvailableEmitter.fire({ ownerUri, resultSetSummary });
				this.onResultSetUpdatedEmitter.fire({ ownerUri, resultSetSummary });
				this.onMessageEmitter.fire({
					ownerUri,
					message: { batchId: 0, isError: false, time: end, message: `(${res.rowCount} row(s) returned)` }
				});
			});
			this.onBatchCompleteEmitter.fire({ ownerUri, batchSummary });
			this.onQueryCompleteEmitter.fire({ ownerUri, batchSummaries: [batchSummary] });
		} catch (err) {
			const end = new Date().toISOString();
			batchSummary.hasError = true;
			batchSummary.executionEnd = end;
			this.onMessageEmitter.fire({
				ownerUri,
				message: { batchId: 0, isError: true, time: end, message: err instanceof Error ? err.message : String(err) }
			});
			this.onBatchCompleteEmitter.fire({ ownerUri, batchSummary });
			this.onQueryCompleteEmitter.fire({ ownerUri, batchSummaries: [batchSummary] });
		}
	}

	public async runQueryAndReturn(ownerUri: string, queryString: string): Promise<azdata.SimpleExecuteResult> {
		const active = this.connections.get(ownerUri);
		if (!active) {
			throw new Error('No active SQLite connection for this URI.');
		}
		return this.runSql(active.db, queryString);
	}

	public async parseSyntax(_ownerUri: string, _query: string): Promise<azdata.SyntaxParseResult> {
		return { parseable: true, errors: [] };
	}

	public async getQueryRows(rowData: azdata.QueryExecuteSubsetParams): Promise<azdata.QueryExecuteSubsetResult> {
		const cached = this.queryResults.get(rowData.ownerUri)?.[rowData.resultSetIndex];
		if (!cached) {
			return { message: '', resultSubset: { rowCount: 0, rows: [] } };
		}
		const slice = cached.rows.slice(rowData.rowsStartIndex, rowData.rowsStartIndex + rowData.rowsCount);
		return { message: '', resultSubset: { rowCount: slice.length, rows: slice } };
	}

	public async disposeQuery(ownerUri: string): Promise<void> {
		this.queryResults.delete(ownerUri);
	}

	public async saveResults(_requestParams: azdata.SaveResultsRequestParams): Promise<azdata.SaveResultRequestResult> {
		return { messages: 'Use CSV/JSON export from results grid.' };
	}

	public async setQueryExecutionOptions(_ownerUri: string, _options: azdata.QueryExecutionOptions): Promise<void> { }

	public registerOnQueryComplete(handler: (result: azdata.QueryExecuteCompleteNotificationResult) => any): vscode.Disposable {
		return this.onQueryCompleteEmitter.event(handler);
	}
	public registerOnBatchStart(handler: (batchInfo: azdata.QueryExecuteBatchNotificationParams) => any): vscode.Disposable {
		return this.onBatchStartEmitter.event(handler);
	}
	public registerOnBatchComplete(handler: (batchInfo: azdata.QueryExecuteBatchNotificationParams) => any): vscode.Disposable {
		return this.onBatchCompleteEmitter.event(handler);
	}
	public registerOnResultSetAvailable(handler: (resultSetInfo: azdata.QueryExecuteResultSetNotificationParams) => any): vscode.Disposable {
		return this.onResultSetAvailableEmitter.event(handler);
	}
	public registerOnResultSetUpdated(handler: (resultSetInfo: azdata.QueryExecuteResultSetNotificationParams) => any): vscode.Disposable {
		return this.onResultSetUpdatedEmitter.event(handler);
	}
	public registerOnMessage(handler: (message: azdata.QueryExecuteMessageParams) => any): vscode.Disposable {
		return this.onMessageEmitter.event(handler);
	}

	public async commitEdit(_ownerUri: string): Promise<void> { }
	public async createRow(_ownerUri: string): Promise<azdata.EditCreateRowResult> {
		return { defaultValues: [], newRowId: 0 };
	}
	public async deleteRow(_ownerUri: string, _rowId: number): Promise<void> { }
	public async disposeEdit(_ownerUri: string): Promise<void> { }
	public async initializeEdit(_ownerUri: string): Promise<void> { }
	public async revertCell(_ownerUri: string): Promise<azdata.EditRevertCellResult> {
		return { cell: { displayValue: '', isNull: true, invariantCultureDisplayValue: '', isDirty: false }, isRowDirty: false };
	}
	public async revertRow(_ownerUri: string): Promise<void> { }
	public async updateCell(_ownerUri: string): Promise<azdata.EditUpdateCellResult> {
		return { cell: { displayValue: '', isNull: true, invariantCultureDisplayValue: '', isDirty: false }, isRowDirty: false };
	}
	public async getEditRows(_rowData: azdata.EditSubsetParams): Promise<azdata.EditSubsetResult> {
		return { rowCount: 0, subset: [] };
	}
	public registerOnEditSessionReady(handler: (ownerUri: string, success: boolean, message: string) => any): vscode.Disposable {
		return this.onEditSessionReadyEmitter.event(e => handler(e.ownerUri, e.success, e.message));
	}

	// --- ObjectExplorerProvider ---

	public async createNewSession(connInfo: azdata.ConnectionInfo): Promise<azdata.ObjectExplorerSessionResponse> {
		const sessionId = `sqlite-oe-${crypto.randomUUID()}`;
		const uri = `sqlite-oe://${sessionId}`;
		const ok = await this.connect(uri, connInfo, false);
		if (!ok) {
			this.onSessionCreatedEmitter.fire({
				success: false,
				sessionId,
				rootNode: { nodePath: '', nodeType: 'Server', label: 'SQLite', isLeaf: true },
				errorMessage: 'Failed to open SQLite database.'
			});
			return { sessionId };
		}
		this.sessions.set(sessionId, { connInfo, uri });
		this.onSessionCreatedEmitter.fire({
			success: true,
			sessionId,
			rootNode: {
				nodePath: 'root',
				nodeType: 'Server',
				label: String(connInfo.options['server'] || ':memory:'),
				isLeaf: false
			}
		});
		return { sessionId };
	}

	public async closeSession(closeSessionInfo: azdata.ObjectExplorerCloseSessionInfo): Promise<azdata.ObjectExplorerCloseSessionResponse> {
		const sessionId = closeSessionInfo.sessionId ?? '';
		const session = this.sessions.get(sessionId);
		if (session) {
			await this.disconnect(session.uri);
			this.sessions.delete(sessionId);
		}
		return { sessionId, success: true };
	}

	public async expandNode(nodeInfo: azdata.ExpandNodeInfo): Promise<boolean> {
		const session = this.sessions.get(nodeInfo.sessionId);
		if (!session) {
			return false;
		}
		const active = this.connections.get(session.uri);
		if (!active) {
			return false;
		}
		const nodePath = nodeInfo.nodePath || 'root';
		const nodes: azdata.NodeInfo[] = [];
		try {
			if (nodePath === 'root') {
				nodes.push(
					{ nodePath: 'folder/tables', nodeType: 'Folder', label: 'Tables', isLeaf: false },
					{ nodePath: 'folder/views', nodeType: 'Folder', label: 'Views', isLeaf: false },
					{ nodePath: 'folder/indexes', nodeType: 'Folder', label: 'Indexes', isLeaf: false },
					{ nodePath: 'folder/triggers', nodeType: 'Folder', label: 'Triggers', isLeaf: false }
				);
			} else if (nodePath === 'folder/tables') {
				const rows = active.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as Array<{ name: string }>;
				for (const r of rows) {
					nodes.push({
						nodePath: `table/${r.name}`,
						nodeType: 'Table',
						label: r.name,
						isLeaf: false,
						metadata: { metadataType: azdata.MetadataType.Table, metadataTypeName: 'Table', name: r.name, schema: 'main', urn: `table/main/${r.name}` }
					});
				}
			} else if (nodePath === 'folder/views') {
				const rows = active.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'view' ORDER BY name`).all() as Array<{ name: string }>;
				for (const r of rows) {
					nodes.push({
						nodePath: `view/${r.name}`,
						nodeType: 'View',
						label: r.name,
						isLeaf: true,
						metadata: { metadataType: azdata.MetadataType.View, metadataTypeName: 'View', name: r.name, schema: 'main', urn: `view/main/${r.name}` }
					});
				}
			} else if (nodePath === 'folder/indexes') {
				const rows = active.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as Array<{ name: string }>;
				for (const r of rows) {
					nodes.push({ nodePath: `index/${r.name}`, nodeType: 'Index', label: r.name, isLeaf: true });
				}
			} else if (nodePath === 'folder/triggers') {
				const rows = active.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name`).all() as Array<{ name: string }>;
				for (const r of rows) {
					nodes.push({ nodePath: `trigger/${r.name}`, nodeType: 'Trigger', label: r.name, isLeaf: true });
				}
			} else if (nodePath.startsWith('table/')) {
				const table = nodePath.slice(6);
				const rows = active.db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all() as Array<{ name: string; type: string }>;
				for (const r of rows) {
					nodes.push({ nodePath: `col/${table}/${r.name}`, nodeType: 'Column', label: `${r.name} (${r.type})`, isLeaf: true });
				}
			}
			this.onExpandCompletedEmitter.fire({ sessionId: nodeInfo.sessionId, nodePath, nodes });
			return true;
		} catch (err) {
			this.onExpandCompletedEmitter.fire({
				sessionId: nodeInfo.sessionId,
				nodePath,
				nodes: [],
				errorMessage: err instanceof Error ? err.message : String(err)
			});
			return false;
		}
	}

	public async refreshNode(nodeInfo: azdata.ExpandNodeInfo): Promise<boolean> {
		return this.expandNode(nodeInfo);
	}

	public async findNodes(_findNodesInfo: azdata.FindNodesInfo): Promise<azdata.ObjectExplorerFindNodesResponse> {
		return { nodes: [] };
	}

	public registerOnSessionCreated(handler: (response: azdata.ObjectExplorerSession) => any): vscode.Disposable {
		return this.onSessionCreatedEmitter.event(handler);
	}
	public registerOnSessionDisconnected(handler: (response: azdata.ObjectExplorerSession) => any): vscode.Disposable {
		return this.onSessionDisconnectedEmitter.event(handler);
	}
	public registerOnExpandCompleted(handler: (response: azdata.ObjectExplorerExpandInfo) => any): vscode.Disposable {
		return this.onExpandCompletedEmitter.event(handler);
	}

	// --- MetadataProvider ---

	public async getMetadata(connectionUri: string): Promise<azdata.ProviderMetadata> {
		const active = this.connections.get(connectionUri);
		if (!active) {
			return { objectMetadata: [] };
		}
		const rows = active.db.prepare(`SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as Array<{ name: string; type: string }>;
		const objectMetadata: azdata.ObjectMetadata[] = rows.map(r => ({
			metadataType: r.type === 'view' ? azdata.MetadataType.View : azdata.MetadataType.Table,
			metadataTypeName: r.type === 'view' ? 'View' : 'Table',
			schema: 'main',
			name: r.name,
			urn: `main.${r.name}`
		}));
		return { objectMetadata };
	}

	public async getDatabases(connectionUri: string): Promise<string[]> {
		const res = await this.listDatabases(connectionUri);
		return res.databaseNames;
	}

	public async getTableInfo(connectionUri: string, metadata: azdata.ObjectMetadata): Promise<azdata.ColumnMetadata[]> {
		const active = this.connections.get(connectionUri);
		if (!active) {
			return [];
		}
		const rows = active.db.prepare(`PRAGMA table_info(${quoteIdent(metadata.name)})`).all() as Array<{ name: string; type: string; dflt_value: string | null }>;
		return rows.map((r, i) =>
			makeColumnMetadata(quoteIdent(r.name), r.dflt_value ?? '', i)
		);
	}

	public async getViewInfo(connectionUri: string, metadata: azdata.ObjectMetadata): Promise<azdata.ColumnMetadata[]> {
		return this.getTableInfo(connectionUri, metadata);
	}

	// --- ScriptingProvider ---

	public registerOnScriptingComplete(_handler: (result: azdata.ScriptingCompleteResult) => any): vscode.Disposable {
		// scripts are returned directly by scriptAsOperation
		return { dispose: () => { } } as vscode.Disposable;
	}

	public async scriptAsOperation(connectionUri: string, operation: azdata.ScriptOperation, metadata: azdata.ObjectMetadata, _paramDetails: azdata.ScriptingParamDetails): Promise<azdata.ScriptingResult> {
		const kind = metadata.metadataType === azdata.MetadataType.View ? 'VIEW' : 'TABLE';
		const name = metadata.schema ? `${quoteIdent(metadata.schema)}.${quoteIdent(metadata.name)}` : quoteIdent(metadata.name);
		let script: string;
		switch (operation) {
			case azdata.ScriptOperation.Select:
				script = `SELECT *\nFROM ${name}\nLIMIT 1000;`;
				break;
			case azdata.ScriptOperation.Delete:
				script = `DROP ${kind} ${name};`;
				break;
			case azdata.ScriptOperation.Create:
				script = await this.scriptCreate(connectionUri, metadata, kind, name);
				break;
			default:
				throw new Error('This script type is not supported for this connection.');
		}
		return { operationId: crypto.randomUUID(), script };
	}

	private async scriptCreate(connectionUri: string, metadata: azdata.ObjectMetadata, _kind: string, _name: string): Promise<string> {
		const result = await this.runQueryAndReturn(connectionUri, `SELECT sql FROM sqlite_master WHERE type IN ('table', 'view') AND name = ${quoteLiteral(metadata.name)}`);
		return `${result.rows[0][0].displayValue};`;
	}
}
