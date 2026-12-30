/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import * as azdata from 'azdata';
import * as mysql from 'mysql2/promise';
import * as crypto from 'crypto';

const PROVIDER_ID = 'MYSQL';

interface ActiveConnection {
	connectionId: string;
	conn: mysql.Connection;
	info: azdata.ConnectionInfo;
	database: string;
}

interface QueryResultCache {
	columnInfo: azdata.IDbColumn[];
	rows: azdata.DbCellValue[][];
}

function toCellValue(value: unknown): azdata.DbCellValue {
	if (value === null || value === undefined) {
		return { displayValue: 'NULL', isNull: true, invariantCultureDisplayValue: 'NULL' };
	}
	if (value instanceof Date) {
		const iso = value.toISOString();
		return { displayValue: iso, isNull: false, invariantCultureDisplayValue: iso };
	}
	if (Buffer.isBuffer(value)) {
		const hex = `0x${value.toString('hex')}`;
		return { displayValue: hex, isNull: false, invariantCultureDisplayValue: hex };
	}
	const str = typeof value === 'object' ? JSON.stringify(value) : String(value);
	return { displayValue: str, isNull: false, invariantCultureDisplayValue: str };
}

function quoteIdent(ident: string): string {
	return `\`${ident.replace(/`/g, '``')}\``;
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

export class MysqlDataProvider implements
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

	private async openMysqlConnection(info: azdata.ConnectionInfo): Promise<{ conn: mysql.Connection; database: string }> {
		const opts = info.options;
		const host = String(opts['server'] || 'localhost');
		const port = opts['port'] ? Number(opts['port']) : 3306;
		const user = String(opts['user'] || 'root');
		const password = opts['password'] ? String(opts['password']) : undefined;
		const database = opts['database'] ? String(opts['database']) : '';
		const sslMode = String(opts['sslMode'] || 'preferred');

		const connConfig: mysql.ConnectionOptions = {
			host,
			port: Number.isFinite(port) && port > 0 ? port : 3306,
			user,
			password,
			database: database || undefined,
			multipleStatements: true
		};

		if (sslMode === 'required') {
			connConfig.ssl = { rejectUnauthorized: true };
		} else if (sslMode === 'disabled') {
			connConfig.ssl = undefined;
		}

		const conn = await mysql.createConnection(connConfig);
		return { conn, database };
	}

	// --- ConnectionProvider ---

	/** `notify` is false for connections ADS does not know about, such as object explorer sessions. */
	public async connect(connectionUri: string, connectionInfo: azdata.ConnectionInfo, notify = true): Promise<boolean> {
		try {
			const { conn, database } = await this.openMysqlConnection(connectionInfo);
			const connectionId = crypto.randomUUID();
			const [verRows] = await conn.query('SELECT VERSION() AS version');
			const serverVersion = Array.isArray(verRows) && verRows[0] && typeof verRows[0] === 'object'
				? String((verRows[0] as Record<string, unknown>)['version'] ?? '')
				: '';

			this.connections.set(connectionUri, { connectionId, conn, info: connectionInfo, database });
			if (notify) {
				this.onConnectionCompleteEmitter.fire({
					ownerUri: connectionUri,
					connectionId,
					connectionSummary: {
						serverName: String(connectionInfo.options['server'] || 'localhost'),
						databaseName: database,
						userName: String(connectionInfo.options['user'] || 'root')
					},
					serverInfo: {
						serverVersion,
						serverMajorVersion: Number(serverVersion.split('.')[0]) || 8,
						serverMinorVersion: Number(serverVersion.split('.')[1]) || 0,
						serverReleaseVersion: 0,
						engineEditionId: 0,
						serverLevel: '',
						serverEdition: 'MySQL',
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
					connectionSummary: {
						serverName: String(connectionInfo.options['server'] || 'localhost'),
						databaseName: String(connectionInfo.options['database'] || ''),
						userName: String(connectionInfo.options['user'] || 'root')
					}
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
			await active.conn.end();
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
		const [rows] = await active.conn.query('SHOW DATABASES');
		const databaseNames = Array.isArray(rows)
			? rows.map(r => String(Object.values(r as Record<string, unknown>)[0]))
			: [];
		return { databaseNames };
	}

	public async changeDatabase(connectionUri: string, newDatabase: string): Promise<boolean> {
		const active = this.connections.get(connectionUri);
		if (!active) {
			return false;
		}
		await active.conn.changeUser({ database: newDatabase });
		active.database = newDatabase;
		this.onConnectionChangedEmitter.fire({
			connectionUri,
			connection: {
				serverName: String(active.info.options['server'] || 'localhost'),
				databaseName: newDatabase,
				userName: String(active.info.options['user'] || 'root')
			}
		});
		return true;
	}

	public async rebuildIntelliSenseCache(connectionUri: string): Promise<void> {
		this.onIntelliSenseCacheCompleteEmitter.fire(connectionUri);
	}

	public async getConnectionString(connectionUri: string, includePassword: boolean): Promise<string> {
		const active = this.connections.get(connectionUri);
		if (!active) {
			return '';
		}
		const o = active.info.options;
		const parts = [
			`Server=${o['server'] || 'localhost'}`,
			`Port=${o['port'] || '3306'}`,
			`User=${o['user'] || 'root'}`
		];
		if (active.database) {
			parts.push(`Database=${active.database}`);
		}
		if (includePassword && o['password']) {
			parts.push(`Password=${o['password']}`);
		}
		return parts.join(';');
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

	/** Result of the last statement in `queryString`. */
	private async executeInternal(ownerUri: string, queryString: string): Promise<azdata.SimpleExecuteResult> {
		return (await this.executeAll(ownerUri, queryString)).pop() ?? { rowCount: 0, columnInfo: [], rows: [] };
	}

	private async executeAll(ownerUri: string, queryString: string): Promise<azdata.SimpleExecuteResult[]> {
		const active = this.connections.get(ownerUri);
		if (!active) {
			throw new Error('No active MySQL connection for this URI.');
		}
		// the server rejects a script without statements, such as a lone comment
		if (!queryString.replace(/(--\s|#)[^\n]*|\/\*(?!!)[\s\S]*?\*\/|;/g, '').trim()) {
			return [];
		}
		const [results, fields] = await active.conn.query(queryString);
		// With several statements (or CALL) both values hold one entry per result; a result
		// without rows has a header as its entry and no fields.
		const list = fields as unknown;
		if (Array.isArray(list) && list.some(f => f === undefined || Array.isArray(f))) {
			return (results as unknown[]).map((result, i) => this.toResult(result, list[i] as mysql.FieldPacket[] | undefined));
		}
		return [this.toResult(results, list as mysql.FieldPacket[] | undefined)];
	}

	private toResult(results: unknown, fields: mysql.FieldPacket[] | undefined): azdata.SimpleExecuteResult {
		if (Array.isArray(results)) {
			const cols: azdata.IDbColumn[] = (fields ?? []).map(f => makeDbColumn(f.name, String(f.type ?? 'unknown'), true));
			const rows: azdata.DbCellValue[][] = (results as Array<Record<string, unknown>>).map(row =>
				cols.map(c => toCellValue(row[c.columnName]))
			);
			return { rowCount: rows.length, columnInfo: cols, rows };
		}
		const affected = (results as mysql.ResultSetHeader)?.affectedRows ?? 0;
		return {
			rowCount: 1,
			columnInfo: [makeDbColumn('affectedRows', 'int', false)],
			rows: [[toCellValue(affected)]]
		};
	}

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
			const results = await this.executeAll(ownerUri, queryString);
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
					message: { batchId: 0, isError: false, time: end, message: `(${res.rowCount} row(s) affected)` }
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
		return this.executeInternal(ownerUri, queryString);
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

	public async setQueryExecutionOptions(_ownerUri: string, _options: azdata.QueryExecutionOptions): Promise<void> {
		// No-op.
	}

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
		const sessionId = `mysql-oe-${crypto.randomUUID()}`;
		const uri = `mysql-oe://${sessionId}`;
		const ok = await this.connect(uri, connInfo, false);
		if (!ok) {
			const session: azdata.ObjectExplorerSession = {
				success: false,
				sessionId,
				rootNode: { nodePath: '', nodeType: 'Server', label: 'MySQL', isLeaf: true },
				errorMessage: 'Failed to connect to MySQL server.'
			};
			this.onSessionCreatedEmitter.fire(session);
			return { sessionId };
		}
		this.sessions.set(sessionId, { connInfo, uri });
		const label = `${connInfo.options['server'] || 'localhost'}:${connInfo.options['port'] || '3306'}`;
		this.onSessionCreatedEmitter.fire({
			success: true,
			sessionId,
			rootNode: { nodePath: 'root', nodeType: 'Server', label, isLeaf: false }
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
				const dbs = await this.listDatabases(session.uri);
				for (const db of dbs.databaseNames) {
					nodes.push({
						nodePath: `db/${db}`,
						nodeType: 'Database',
						label: db,
						isLeaf: false,
						metadata: { metadataType: azdata.MetadataType.Table, metadataTypeName: 'Database', name: db, schema: db, urn: `db/${db}` }
					});
				}
			} else if (nodePath.startsWith('db/')) {
				const db = nodePath.slice(3);
				nodes.push(
					{ nodePath: `folder/${db}/tables`, nodeType: 'Folder', label: 'Tables', isLeaf: false },
					{ nodePath: `folder/${db}/views`, nodeType: 'Folder', label: 'Views', isLeaf: false }
				);
			} else if (nodePath.startsWith('folder/') && nodePath.endsWith('/tables')) {
				const db = nodePath.slice(7, -7);
				const [rows] = await active.conn.query(
					`SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME`,
					[db]
				);
				for (const r of (rows as Array<{ name: string }>)) {
					nodes.push({
						nodePath: `table/${db}/${r.name}`,
						nodeType: 'Table',
						label: r.name,
						isLeaf: false,
						metadata: { metadataType: azdata.MetadataType.Table, metadataTypeName: 'Table', name: r.name, schema: db, urn: `table/${db}/${r.name}` }
					});
				}
			} else if (nodePath.startsWith('folder/') && nodePath.endsWith('/views')) {
				const db = nodePath.slice(7, -6);
				const [rows] = await active.conn.query(
					`SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'VIEW' ORDER BY TABLE_NAME`,
					[db]
				);
				for (const r of (rows as Array<{ name: string }>)) {
					nodes.push({
						nodePath: `view/${db}/${r.name}`,
						nodeType: 'View',
						label: r.name,
						isLeaf: true,
						metadata: { metadataType: azdata.MetadataType.View, metadataTypeName: 'View', name: r.name, schema: db, urn: `view/${db}/${r.name}` }
					});
				}
			} else if (nodePath.startsWith('table/')) {
				const [, db, table] = nodePath.split('/');
				const [rows] = await active.conn.query(`DESCRIBE ${quoteIdent(db)}.${quoteIdent(table)}`);
				for (const r of (rows as Array<{ Field: string; Type: string }>)) {
					nodes.push({
						nodePath: `col/${db}/${table}/${r.Field}`,
						nodeType: 'Column',
						label: `${r.Field} (${r.Type})`,
						isLeaf: true
					});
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
		const [rows] = await active.conn.query(
			`SELECT TABLE_SCHEMA AS schemaName, TABLE_NAME AS name, TABLE_TYPE AS type FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()`
		);
		const objectMetadata: azdata.ObjectMetadata[] = (rows as Array<{ schemaName: string; name: string; type: string }>).map(r => ({
			metadataType: r.type === 'VIEW' ? azdata.MetadataType.View : azdata.MetadataType.Table,
			metadataTypeName: r.type === 'VIEW' ? 'View' : 'Table',
			schema: r.schemaName,
			name: r.name,
			urn: `${r.schemaName}.${r.name}`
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
		const target = metadata.schema ? `${quoteIdent(metadata.schema)}.${quoteIdent(metadata.name)}` : quoteIdent(metadata.name);
		const [rows] = await active.conn.query(`DESCRIBE ${target}`);
		return (rows as Array<{ Field: string; Type: string; Default: string | null }>).map((r, i) =>
			makeColumnMetadata(quoteIdent(r.Field), r.Default ?? '', i)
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

	private async scriptCreate(connectionUri: string, _metadata: azdata.ObjectMetadata, kind: string, name: string): Promise<string> {
		const result = await this.executeInternal(connectionUri, `SHOW CREATE ${kind} ${name}`);
		return `${result.rows[0][1].displayValue};`;
	}
}
