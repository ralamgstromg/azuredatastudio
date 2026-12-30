/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import * as azdata from 'azdata';
import * as crypto from 'crypto';
import { DuckDBInstance, DuckDBConnection } from '@duckdb/node-api';

const PROVIDER_ID = 'DUCKDB';

interface ActiveConnection {
	connectionId: string;
	instance: DuckDBInstance;
	conn: DuckDBConnection;
	info: azdata.ConnectionInfo;
	dbPath: string;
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
	if (typeof value === 'bigint') {
		const str = value.toString();
		return { displayValue: str, isNull: false, invariantCultureDisplayValue: str };
	}
	if (value instanceof Date) {
		const iso = value.toISOString();
		return { displayValue: iso, isNull: false, invariantCultureDisplayValue: iso };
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

export class DuckDBDataProvider implements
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
	private async runSql(conn: DuckDBConnection, query: string): Promise<azdata.SimpleExecuteResult> {
		return this.readResult(await conn.runAndReadAll(query));
	}

	private async runStatements(conn: DuckDBConnection, query: string): Promise<azdata.SimpleExecuteResult[]> {
		// extractStatements rejects a script without statements, such as a lone comment
		if (!query.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|;/g, '').trim()) {
			return [];
		}
		const statements = await conn.extractStatements(query);
		const results: azdata.SimpleExecuteResult[] = [];
		for (let i = 0; i < statements.count; i++) {
			const prepared = await statements.prepare(i);
			results.push(this.readResult(await prepared.runAndReadAll()));
		}
		return results;
	}

	private readResult(reader: Awaited<ReturnType<DuckDBConnection['runAndReadAll']>>): azdata.SimpleExecuteResult {
		const colNames = reader.columnNames();
		const colTypes = reader.columnTypes();
		const rawRows = reader.getRows();

		const columnInfo: azdata.IDbColumn[] = colNames.map((name, i) =>
			makeDbColumn(name, colTypes[i] ? String(colTypes[i]) : 'unknown', true)
		);

		const rows: azdata.DbCellValue[][] = rawRows.map(row => row.map(val => toCellValue(val)));
		return { rowCount: rows.length, columnInfo, rows };
	}

	// --- ConnectionProvider ---

	/** `notify` is false for connections ADS does not know about, such as object explorer sessions. */
	public async connect(connectionUri: string, connectionInfo: azdata.ConnectionInfo, notify = true): Promise<boolean> {
		const dbPath = String(connectionInfo.options['server'] || ':memory:');
		const database = String(connectionInfo.options['database'] || 'main');
		const readOnly = String(connectionInfo.options['readOnly'] || 'false') === 'true';

		try {
			const options: Record<string, string> = {};
			if (readOnly && dbPath !== ':memory:') {
				options['access_mode'] = 'READ_ONLY';
			}
			const instance = await DuckDBInstance.create(dbPath, options);
			const conn = await instance.connect();
			const connectionId = crypto.randomUUID();
			let serverVersion = '';
			try {
				const verRes = await this.runSql(conn, 'SELECT version() AS version');
				serverVersion = verRes.rows[0]?.[0]?.displayValue ?? '';
			} catch {
				// Ignore version probe errors.
			}

			this.connections.set(connectionUri, { connectionId, instance, conn, info: connectionInfo, dbPath, database });
			if (notify) {
				this.onConnectionCompleteEmitter.fire({
					ownerUri: connectionUri,
					connectionId,
					connectionSummary: {
						serverName: dbPath,
						databaseName: database,
						userName: ''
					},
					serverInfo: {
						serverVersion,
						serverMajorVersion: 1,
						serverMinorVersion: 0,
						serverReleaseVersion: 0,
						engineEditionId: 0,
						serverLevel: '',
						serverEdition: 'DuckDB',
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
					connectionSummary: { serverName: dbPath, databaseName: database, userName: '' }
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
			active.conn.closeSync();
			active.instance.closeSync();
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
		const res = await this.runSql(active.conn, 'SELECT schema_name FROM information_schema.schemata ORDER BY schema_name');
		return { databaseNames: res.rows.map(r => r[0]?.displayValue ?? 'main') };
	}

	public async changeDatabase(connectionUri: string, newDatabase: string): Promise<boolean> {
		const active = this.connections.get(connectionUri);
		if (!active) {
			return false;
		}
		await active.conn.run(`SET schema = ${quoteIdent(newDatabase)}`);
		active.database = newDatabase;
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
		return active ? `duckdb://${active.dbPath}` : '';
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
				throw new Error('No active DuckDB connection for this URI.');
			}
			const results = await this.runStatements(active.conn, queryString);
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
			throw new Error('No active DuckDB connection for this URI.');
		}
		return this.runSql(active.conn, queryString);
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
		return { messages: 'Use DuckDB COPY TO syntax or results grid export.' };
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
		const sessionId = `duckdb-oe-${crypto.randomUUID()}`;
		const uri = `duckdb-oe://${sessionId}`;
		const ok = await this.connect(uri, connInfo, false);
		if (!ok) {
			this.onSessionCreatedEmitter.fire({
				success: false,
				sessionId,
				rootNode: { nodePath: '', nodeType: 'Server', label: 'DuckDB', isLeaf: true },
				errorMessage: 'Failed to open DuckDB database.'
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
				const dbs = await this.listDatabases(session.uri);
				for (const schema of dbs.databaseNames) {
					nodes.push({ nodePath: `schema/${schema}`, nodeType: 'Database', label: schema, isLeaf: false });
				}
			} else if (nodePath.startsWith('schema/')) {
				const schema = nodePath.slice(7);
				nodes.push(
					{ nodePath: `folder/${schema}/tables`, nodeType: 'Folder', label: 'Tables', isLeaf: false },
					{ nodePath: `folder/${schema}/views`, nodeType: 'Folder', label: 'Views', isLeaf: false }
				);
			} else if (nodePath.startsWith('folder/') && nodePath.endsWith('/tables')) {
				const schema = nodePath.slice(7, -7);
				const safeSchema = schema.replace(/'/g, "''");
				const res = await this.runSql(
					active.conn,
					`SELECT table_name FROM information_schema.tables WHERE table_schema = '${safeSchema}' AND table_type = 'BASE TABLE' ORDER BY table_name`
				);
				for (const r of res.rows) {
					const name = r[0].displayValue;
					nodes.push({
						nodePath: `table/${schema}/${name}`,
						nodeType: 'Table',
						label: name,
						isLeaf: false,
						metadata: { metadataType: azdata.MetadataType.Table, metadataTypeName: 'Table', name, schema, urn: `table/${schema}/${name}` }
					});
				}
			} else if (nodePath.startsWith('folder/') && nodePath.endsWith('/views')) {
				const schema = nodePath.slice(7, -6);
				const safeSchema = schema.replace(/'/g, "''");
				const res = await this.runSql(
					active.conn,
					`SELECT table_name FROM information_schema.tables WHERE table_schema = '${safeSchema}' AND table_type = 'VIEW' ORDER BY table_name`
				);
				for (const r of res.rows) {
					const name = r[0].displayValue;
					nodes.push({
						nodePath: `view/${schema}/${name}`,
						nodeType: 'View',
						label: name,
						isLeaf: true,
						metadata: { metadataType: azdata.MetadataType.View, metadataTypeName: 'View', name, schema, urn: `view/${schema}/${name}` }
					});
				}
			} else if (nodePath.startsWith('table/')) {
				const [, schema, table] = nodePath.split('/');
				const res = await this.runSql(active.conn, `DESCRIBE ${quoteIdent(schema)}.${quoteIdent(table)}`);
				for (const r of res.rows) {
					const colName = r[0]?.displayValue ?? '';
					const colType = r[1]?.displayValue ?? '';
					nodes.push({ nodePath: `col/${schema}/${table}/${colName}`, nodeType: 'Column', label: `${colName} (${colType})`, isLeaf: true });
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
		const res = await this.runSql(active.conn, `SELECT table_schema, table_name, table_type FROM information_schema.tables ORDER BY table_schema, table_name`);
		const objectMetadata: azdata.ObjectMetadata[] = res.rows.map(r => {
			const isView = r[2]?.displayValue === 'VIEW';
			const schema = r[0]?.displayValue ?? 'main';
			const name = r[1]?.displayValue ?? '';
			return {
				metadataType: isView ? azdata.MetadataType.View : azdata.MetadataType.Table,
				metadataTypeName: isView ? 'View' : 'Table',
				schema,
				name,
				urn: `${schema}.${name}`
			};
		});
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
		const res = await this.runSql(active.conn, `DESCRIBE ${target}`);
		return res.rows.map((r, i) =>
			makeColumnMetadata(quoteIdent(r[0]?.displayValue ?? ''), r[4]?.displayValue ?? '', i)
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

	private async scriptCreate(connectionUri: string, metadata: azdata.ObjectMetadata, kind: string, _name: string): Promise<string> {
		const source = kind === 'VIEW' ? 'duckdb_views() WHERE view_name' : 'duckdb_tables() WHERE table_name';
		const result = await this.runQueryAndReturn(connectionUri, `SELECT sql FROM ${source} = ${quoteLiteral(metadata.name)} AND schema_name = ${quoteLiteral(metadata.schema || 'main')}`);
		return result.rows[0][0].displayValue;
	}
}
