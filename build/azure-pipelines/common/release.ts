/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

'use strict';

import { CosmosClient } from '@azure/cosmos';

interface Config {
	id: string;
	frozen: boolean;
}

function createDefaultConfig(quality: string): Config {
	return {
		id: quality,
		frozen: false
	};
}

function getCosmosClient(): CosmosClient {
	return new CosmosClient({
		endpoint: process.env['AZURE_DOCUMENTDB_ENDPOINT']!,
		key: process.env['AZURE_DOCUMENTDB_MASTERKEY']!
	});
}

async function getConfig(quality: string): Promise<Config> {
	const client = getCosmosClient();
	const container = client.database('builds').container('config');
	const query = {
		query: `SELECT TOP 1 * FROM c WHERE c.id = @quality`,
		parameters: [
			{ name: '@quality', value: quality }
		]
	};

	try {
		const { resources } = await container.items.query<Config>(query).fetchAll();
		return !resources || resources.length === 0 ? createDefaultConfig(quality) : resources[0];
	} catch (err: any) {
		if (err && err.code === 409) {
			return createDefaultConfig(quality);
		}
		throw err;
	}
}

async function doRelease(commit: string, quality: string): Promise<void> {
	const client = getCosmosClient();
	const container = client.database('builds').container(quality);
	const query = {
		query: 'SELECT TOP 1 * FROM c WHERE c.id = @id',
		parameters: [{ name: '@id', value: commit }]
	};

	let updateTries = 0;

	async function update(): Promise<void> {
		updateTries++;
		const { resources } = await container.items.query<any>(query).fetchAll();
		if (resources.length !== 1) {
			throw new Error('No documents');
		}

		const release = resources[0];
		release.isReleased = true;

		try {
			await container.item(release.id, release.id).replace(release);
			console.log('Build successfully updated.');
		} catch (err: any) {
			if (err && err.code === 409 && updateTries < 5) {
				return update();
			}
			throw err;
		}
	}

	return update();
}

async function release(commit: string, quality: string): Promise<void> {
	const config = await getConfig(quality);

	console.log('Quality config:', config);

	if (config.frozen) {
		console.log(`Skipping release because quality ${quality} is frozen.`);
		return;
	}

	await doRelease(commit, quality);
}

function env(name: string): string {
	const result = process.env[name];

	if (!result) {
		throw new Error(`Skipping release due to missing env: ${name}`);
	}

	return result;
}

async function main(): Promise<void> {
	const commit = env('BUILD_SOURCEVERSION');
	const quality = env('VSCODE_QUALITY');

	await release(commit, quality);
}

main().catch(err => {
	console.error(err);
	process.exit(1);
});
