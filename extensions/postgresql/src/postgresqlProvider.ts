/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import * as azdata from 'azdata';
import * as crypto from 'crypto';
import { readFileSync } from 'fs';
import postgres = require('postgres');

const PROVIDER_ID = 'PGSQL';
const USER_SCHEMAS = `n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'`;

interface ActiveConnection {
	sql: postgres.Sql;
	info: azdata.ConnectionInfo;
	database: string;
	types: Map<number, string>;
	notices: string[];
	running?: { cancel(): void };
}

interface ResultSet {
	columnInfo: azdata.IDbColumn[];
	rows: azdata.DbCellValue[][];
	command: string;
	affected: number;
}

interface OeSession {
	info: azdata.ConnectionInfo;
	// PostgreSQL cannot query across databases, so the tree keeps one client per expanded database.
	clients: Map<string, Promise<ActiveConnection>>;
}

/** Values arrive as the server's own text representation, so no precision or time zone is lost. */
function toCellValue(value: Buffer | null): azdata.DbCellValue {
	const text = value === null ? 'NULL' : value.toString('utf8');
	return { displayValue: text, isNull: value === null, invariantCultureDisplayValue: text };
}

function quoteIdent(ident: string): string {
	return `"${ident.replace(/"/g, '""')}"`;
}

function makeDbColumn(columnName: string, dataTypeName: string): azdata.IDbColumn {
	return {
		allowDBNull: true,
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

function errorText(err: unknown): string {
	const e = err as { message?: string; detail?: string; hint?: string };
	return [e?.message ?? String(err), e?.detail && `Detail: ${e.detail}`, e?.hint && `Hint: ${e.hint}`].filter(Boolean).join('\n');
}

function sslOption(options: { [name: string]: any }): postgres.Options<{}>['ssl'] {
	const mode = String(options['sslmode'] || 'prefer');
	const ca = options['sslrootcert'] ? readFileSync(String(options['sslrootcert'])) : undefined;
	switch (mode) {
		case 'disable': return false;
		case 'require': return 'require';
		case 'verify-ca': return { ca, rejectUnauthorized: true, checkServerIdentity: () => undefined };
		case 'verify-full': return { ca, rejectUnauthorized: true };
		default: return 'prefer';
	}
}

function summaryOf(info: azdata.ConnectionInfo, database: string): azdata.ConnectionSummary {
	return {
		serverName: String(info.options['host'] || 'localhost'),
		databaseName: database,
		userName: String(info.options['user'] || 'postgres')
	};
}

function databaseOf(info: azdata.ConnectionInfo): string {
	return String(info.options['dbname'] || 'postgres');
}

async function openClient(info: azdata.ConnectionInfo, database: string): Promise<ActiveConnection> {
	const o = info.options;
	const notices: string[] = [];
	const sql = postgres({
		host: String(o['host'] || 'localhost'),
		port: Number(o['port']) || 5432,
		user: String(o['user'] || 'postgres'),
		password: o['password'] ? String(o['password']) : undefined,
		database,
		ssl: sslOption(o),
		connect_timeout: Number(o['connectTimeout']) || 15,
		connection: { application_name: String(o['applicationName'] || 'azdata') },
		// A single long-lived connection keeps session state (transactions, temp tables, SET) between runs.
		max: 1,
		max_lifetime: null,
		onnotice: notice => notices.push(String(notice.message))
	});
	try {
		const types = await sql<{ oid: number; typname: string }[]>`SELECT oid::int, typname FROM pg_type`;
		return { sql, info, database, notices, types: new Map(types.map(t => [t.oid, t.typname])) };
	} catch (err) {
		await sql.end({ timeout: 0 });
		throw err;
	}
}

async function execute(active: ActiveConnection, text: string): Promise<ResultSet[]> {
	// Simple protocol (no parameters): several statements run in one round trip, one result per statement.
	const query = active.sql.unsafe(text).raw();
	active.running = query;
	try {
		const response: any = await query;
		const results: any[] = response.command === undefined && response[0]?.count !== undefined ? response : [response];
		return results.map(result => ({
			columnInfo: (result.columns ?? []).map((c: { name: string; type: number }) => makeDbColumn(c.name, active.types.get(c.type) ?? 'unknown')),
			rows: Array.from(result as ArrayLike<(Buffer | null)[]>, row => row.map(toCellValue)),
			command: result.command ?? '',
			affected: result.count ?? 0
		}));
	} finally {
		active.running = undefined;
	}
}

async function listDatabaseNames(active: ActiveConnection): Promise<string[]> {
	const rows = await active.sql<{ datname: string }[]>`SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate ORDER BY datname`;
	return rows.map(r => r.datname);
}

async function listColumns(active: ActiveConnection, schema: string, table: string) {
	return active.sql<{ name: string; type: string; defaultValue: string | null }[]>`
		SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, pg_get_expr(d.adbin, d.adrelid) AS "defaultValue"
		FROM pg_attribute a
		JOIN pg_class c ON c.oid = a.attrelid
		JOIN pg_namespace n ON n.oid = c.relnamespace
		LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
		WHERE n.nspname = ${schema} AND c.relname = ${table} AND a.attnum > 0 AND NOT a.attisdropped
		ORDER BY a.attnum`;
}

/** Relation kinds: tables, partitioned and foreign tables; views and materialized views. */
const RELATION_KINDS = { tables: ['r', 'p', 'f'], views: ['v', 'm'] };

export class PostgresDataProvider implements
	azdata.ConnectionProvider,
	azdata.QueryProvider,
	azdata.ObjectExplorerProvider,
	azdata.MetadataProvider, azdata.ScriptingProvider {

	public readonly providerId = PROVIDER_ID;

	private readonly connections = new Map<string, ActiveConnection>();
	private readonly sessions = new Map<string, OeSession>();
	private readonly queryResults = new Map<string, ResultSet[]>();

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

	// --- ConnectionProvider ---

	public async connect(connectionUri: string, connectionInfo: azdata.ConnectionInfo): Promise<boolean> {
		const database = databaseOf(connectionInfo);
		try {
			await this.disconnect(connectionUri);
			const active = await openClient(connectionInfo, database);
			this.connections.set(connectionUri, active);
			const [{ version }] = await active.sql<{ version: string }[]>`SELECT current_setting('server_version') AS version`;
			const [major, minor] = version.split(/[.\s]/).map(part => parseInt(part, 10));
			this.onConnectionCompleteEmitter.fire({
				ownerUri: connectionUri,
				connectionId: crypto.randomUUID(),
				connectionSummary: summaryOf(connectionInfo, database),
				serverInfo: {
					serverVersion: version,
					serverMajorVersion: major || 0,
					serverMinorVersion: minor || 0,
					serverReleaseVersion: 0,
					engineEditionId: 0,
					serverLevel: '',
					serverEdition: 'PostgreSQL',
					isCloud: false,
					azureVersion: 0,
					osVersion: '',
					options: {}
				}
			});
			this.onIntelliSenseCacheCompleteEmitter.fire(connectionUri);
			return true;
		} catch (err) {
			this.onConnectionCompleteEmitter.fire({
				ownerUri: connectionUri,
				errorMessage: errorText(err),
				connectionSummary: summaryOf(connectionInfo, database)
			});
			return false;
		}
	}

	public async disconnect(connectionUri: string): Promise<boolean> {
		const active = this.connections.get(connectionUri);
		if (!active) {
			return false;
		}
		this.connections.delete(connectionUri);
		this.queryResults.delete(connectionUri);
		await active.sql.end({ timeout: 1 });
		return true;
	}

	public async cancelConnect(_connectionUri: string): Promise<boolean> {
		return true;
	}

	public async listDatabases(connectionUri: string): Promise<azdata.ListDatabasesResult> {
		const active = this.connections.get(connectionUri);
		return { databaseNames: active ? await listDatabaseNames(active) : [] };
	}

	public async changeDatabase(connectionUri: string, newDatabase: string): Promise<boolean> {
		const active = this.connections.get(connectionUri);
		if (!active) {
			return false;
		}
		// Open the new connection first so a failure leaves the current one usable.
		const next = await openClient(active.info, newDatabase);
		this.connections.set(connectionUri, next);
		await active.sql.end({ timeout: 1 });
		this.onConnectionChangedEmitter.fire({ connectionUri, connection: summaryOf(active.info, newDatabase) });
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
		const password = includePassword && o['password'] ? `:${encodeURIComponent(o['password'])}` : '';
		return `postgresql://${encodeURIComponent(o['user'] || 'postgres')}${password}@${o['host'] || 'localhost'}:${o['port'] || 5432}/${encodeURIComponent(active.database)}`;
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

	public async cancelQuery(ownerUri: string): Promise<azdata.QueryCancelResult> {
		this.connections.get(ownerUri)?.running?.cancel();
		return { messages: '' };
	}

	public async runQuery(ownerUri: string, selection: azdata.ISelectionData | undefined): Promise<void> {
		const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === ownerUri);
		let queryText = '';
		if (doc) {
			const range = selection && new vscode.Range(selection.startLine, selection.startColumn, selection.endLine, selection.endColumn);
			queryText = !range || range.isEmpty ? doc.getText() : doc.getText(range);
		}
		// Results are reported through events; returning now keeps Cancel responsive.
		void this.runQueryString(ownerUri, queryText);
	}

	public async runQueryStatement(ownerUri: string, line: number, column: number): Promise<void> {
		await this.runQuery(ownerUri, { startLine: line, startColumn: column, endLine: line, endColumn: column });
	}

	public async runQueryString(ownerUri: string, queryString: string): Promise<void> {
		const started = Date.now();
		const batchSummary: azdata.BatchSummary = {
			id: 0,
			hasError: false,
			selection: { startLine: 0, startColumn: 0, endLine: 0, endColumn: 0 },
			resultSetSummaries: [],
			executionStart: new Date(started).toISOString(),
			executionEnd: '',
			executionElapsed: ''
		};
		const message = (text: string, isError = false) => this.onMessageEmitter.fire({
			ownerUri,
			message: { batchId: 0, isError, time: new Date().toISOString(), message: text }
		});

		this.queryResults.delete(ownerUri);
		this.onBatchStartEmitter.fire({ ownerUri, batchSummary });
		const active = this.connections.get(ownerUri);
		try {
			if (!active) {
				throw new Error('No active PostgreSQL connection for this editor.');
			}
			active.notices.length = 0;
			const results = await execute(active, queryString);
			const sets = results.filter(r => r.columnInfo.length > 0);
			this.queryResults.set(ownerUri, sets);
			sets.forEach((set, id) => {
				const resultSetSummary: azdata.ResultSetSummary = { id, batchId: 0, rowCount: set.rows.length, columnInfo: set.columnInfo, complete: true };
				batchSummary.resultSetSummaries!.push(resultSetSummary);
				this.onResultSetAvailableEmitter.fire({ ownerUri, resultSetSummary });
				this.onResultSetUpdatedEmitter.fire({ ownerUri, resultSetSummary });
			});
			active.notices.forEach(notice => message(notice));
			results.forEach(r => message(r.columnInfo.length > 0 ? `(${r.rows.length} row(s) returned)` : `${r.command} (${r.affected} row(s) affected)`));
		} catch (err) {
			batchSummary.hasError = true;
			message(errorText(err), true);
		}
		batchSummary.executionEnd = new Date().toISOString();
		batchSummary.executionElapsed = new Date(Date.now() - started).toISOString().slice(11, 23);
		this.onBatchCompleteEmitter.fire({ ownerUri, batchSummary });
		this.onQueryCompleteEmitter.fire({ ownerUri, batchSummaries: [batchSummary] });
	}

	public async runQueryAndReturn(ownerUri: string, queryString: string): Promise<azdata.SimpleExecuteResult> {
		const active = this.connections.get(ownerUri);
		if (!active) {
			throw new Error('No active PostgreSQL connection for this URI.');
		}
		const results = await execute(active, queryString);
		const last = results[results.length - 1];
		return { rowCount: last.rows.length, columnInfo: last.columnInfo, rows: last.rows };
	}

	public async parseSyntax(_ownerUri: string, _query: string): Promise<azdata.SyntaxParseResult> {
		return { parseable: true, errors: [] };
	}

	public async getQueryRows(rowData: azdata.QueryExecuteSubsetParams): Promise<azdata.QueryExecuteSubsetResult> {
		const set = this.queryResults.get(rowData.ownerUri)?.[rowData.resultSetIndex];
		const rows = set?.rows.slice(rowData.rowsStartIndex, rowData.rowsStartIndex + rowData.rowsCount) ?? [];
		return { message: '', resultSubset: { rowCount: rows.length, rows } };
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
		const sessionId = `pgsql-oe-${crypto.randomUUID()}`;
		const session: OeSession = { info: connInfo, clients: new Map() };
		this.sessions.set(sessionId, session);
		// The session id must reach the caller before the creation event.
		void this.sessionClient(session, databaseOf(connInfo)).then(
			() => this.onSessionCreatedEmitter.fire({
				success: true,
				sessionId,
				rootNode: { nodePath: 'root', nodeType: 'Server', label: `${connInfo.options['host'] || 'localhost'}:${connInfo.options['port'] || 5432}`, isLeaf: false }
			}),
			err => this.onSessionCreatedEmitter.fire({
				success: false,
				sessionId,
				rootNode: { nodePath: '', nodeType: 'Server', label: 'PostgreSQL', isLeaf: true },
				errorMessage: errorText(err)
			}));
		return { sessionId };
	}

	private sessionClient(session: OeSession, database: string): Promise<ActiveConnection> {
		let client = session.clients.get(database);
		if (!client) {
			client = openClient(session.info, database);
			session.clients.set(database, client);
			client.catch(() => session.clients.delete(database));
		}
		return client;
	}

	public async closeSession(closeSessionInfo: azdata.ObjectExplorerCloseSessionInfo): Promise<azdata.ObjectExplorerCloseSessionResponse> {
		const sessionId = closeSessionInfo.sessionId ?? '';
		const session = this.sessions.get(sessionId);
		this.sessions.delete(sessionId);
		for (const client of session?.clients.values() ?? []) {
			await client.then(c => c.sql.end({ timeout: 1 }), () => undefined);
		}
		return { sessionId, success: true };
	}

	public async expandNode(nodeInfo: azdata.ExpandNodeInfo): Promise<boolean> {
		const session = this.sessions.get(nodeInfo.sessionId);
		if (!session) {
			return false;
		}
		const nodePath = nodeInfo.nodePath || 'root';
		void this.childNodes(session, nodePath).then(
			nodes => this.onExpandCompletedEmitter.fire({ sessionId: nodeInfo.sessionId, nodePath, nodes }),
			err => this.onExpandCompletedEmitter.fire({ sessionId: nodeInfo.sessionId, nodePath, nodes: [], errorMessage: errorText(err) }));
		return true;
	}

	/** Paths are `root`, then `database[/schema[/tables|views[/relation]]]` with each segment URI encoded. */
	private async childNodes(session: OeSession, nodePath: string): Promise<azdata.NodeInfo[]> {
		const child = (name: string) => nodePath === 'root' ? encodeURIComponent(name) : `${nodePath}/${encodeURIComponent(name)}`;
		if (nodePath === 'root') {
			const names = await listDatabaseNames(await this.sessionClient(session, databaseOf(session.info)));
			return names.map(name => ({
				nodePath: child(name), nodeType: 'Database', label: name, isLeaf: false,
				metadata: { metadataType: azdata.MetadataType.Table, metadataTypeName: 'Database', name, schema: '', urn: child(name) }
			}));
		}

		const [database, schema, folder, relation] = nodePath.split('/').map(decodeURIComponent);
		const active = await this.sessionClient(session, database);
		if (schema === undefined) {
			const schemas = await active.sql.unsafe<{ nspname: string }[]>(`SELECT n.nspname FROM pg_namespace n WHERE ${USER_SCHEMAS} ORDER BY 1`);
			return schemas.map(s => ({ nodePath: child(s.nspname), nodeType: 'Folder', label: s.nspname, isLeaf: false }));
		}
		if (folder === undefined) {
			return [
				{ nodePath: child('tables'), nodeType: 'Folder', label: 'Tables', isLeaf: false },
				{ nodePath: child('views'), nodeType: 'Folder', label: 'Views', isLeaf: false }
			];
		}
		if (relation === undefined) {
			const type = folder === 'views' ? 'View' : 'Table';
			const rows = await active.sql<{ name: string }[]>`
				SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
				WHERE n.nspname = ${schema} AND c.relkind IN ${active.sql(RELATION_KINDS[folder as keyof typeof RELATION_KINDS])}
				ORDER BY c.relname`;
			return rows.map(r => ({
				nodePath: child(r.name), nodeType: type, label: r.name, isLeaf: false,
				metadata: {
					metadataType: type === 'View' ? azdata.MetadataType.View : azdata.MetadataType.Table,
					metadataTypeName: type, name: r.name, schema, urn: child(r.name)
				}
			}));
		}
		const columns = await listColumns(active, schema, relation);
		return columns.map(c => ({ nodePath: child(c.name), nodeType: 'Column', label: `${c.name} (${c.type})`, isLeaf: true }));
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
		const rows = await active.sql.unsafe<{ schema: string; name: string; kind: string }[]>(`
			SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind
			FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
			WHERE c.relkind IN ('r', 'p', 'f', 'v', 'm') AND ${USER_SCHEMAS}
			ORDER BY 1, 2`);
		return {
			objectMetadata: rows.map(r => {
				const isView = RELATION_KINDS.views.includes(r.kind);
				return {
					metadataType: isView ? azdata.MetadataType.View : azdata.MetadataType.Table,
					metadataTypeName: isView ? 'View' : 'Table',
					schema: r.schema,
					name: r.name,
					urn: `${r.schema}.${r.name}`
				};
			})
		};
	}

	public async getDatabases(connectionUri: string): Promise<string[]> {
		return (await this.listDatabases(connectionUri)).databaseNames;
	}

	public async getTableInfo(connectionUri: string, metadata: azdata.ObjectMetadata): Promise<azdata.ColumnMetadata[]> {
		const active = this.connections.get(connectionUri);
		if (!active) {
			return [];
		}
		const columns = await listColumns(active, metadata.schema || 'public', metadata.name);
		return columns.map((c, ordinal) => ({
			hasExtendedProperties: false,
			defaultValue: c.defaultValue ?? '',
			escapedName: quoteIdent(c.name),
			isComputed: false,
			isDeterministic: false,
			isIdentity: false,
			ordinal,
			isCalculated: false,
			isKey: false,
			isTrustworthyForUniqueness: false
		}));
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
		const active = this.connections.get(connectionUri);
		if (!active) {
			throw new Error('No active PostgreSQL connection for this URI.');
		}
		if (kind === 'VIEW') {
			const [view] = await active.sql<{ definition: string }[]>`SELECT pg_get_viewdef(${name}::regclass, true) AS definition`;
			return `CREATE VIEW ${name} AS\n${view.definition}`;
		}
		// PostgreSQL has no SHOW CREATE TABLE: columns and constraints are read from the catalog.
		const columns = await active.sql<{ name: string; type: string; required: boolean; def: string | null }[]>`
			SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS required, pg_get_expr(d.adbin, d.adrelid) AS def
			FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
			WHERE a.attrelid = ${name}::regclass AND a.attnum > 0 AND NOT a.attisdropped
			ORDER BY a.attnum`;
		const constraints = await active.sql<{ name: string; definition: string }[]>`
			SELECT conname AS name, pg_get_constraintdef(oid) AS definition
			FROM pg_constraint WHERE conrelid = ${name}::regclass AND contype IN ('p', 'u', 'f', 'c') ORDER BY contype DESC, conname`;
		const lines = [
			...columns.map(c => `${quoteIdent(c.name)} ${c.type}${c.def === null ? '' : ` DEFAULT ${c.def}`}${c.required ? ' NOT NULL' : ''}`),
			...constraints.map(c => `CONSTRAINT ${quoteIdent(c.name)} ${c.definition}`)
		];
		return `CREATE TABLE ${name} (\n\t${lines.join(',\n\t')}\n);`;
	}
}
