/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

'use strict';

import * as fs from 'fs';
import { Readable } from 'stream';
import * as crypto from 'crypto';
import * as mime from 'mime';
import * as minimist from 'minimist';
import { CosmosClient } from '@azure/cosmos';
import { BlobServiceClient, BlockBlobClient, ContainerClient, StorageRetryPolicyType } from '@azure/storage-blob';

// {{SQL CARBON EDIT}}
if (process.argv.length < 9) {
	console.error('Usage: node publish.js <product_quality> <platform> <file_type> <file_name> <version> <is_update> <file> [commit_id]');
	process.exit(-1);
}

function hashStream(hashName: string, stream: Readable): Promise<string> {
	return new Promise<string>((c, e) => {
		const shasum = crypto.createHash(hashName);

		stream
			.on('data', shasum.update.bind(shasum))
			.on('error', e)
			.on('close', () => c(shasum.digest('hex')));
	});
}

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

function getConfig(quality: string): Promise<Config> {
	console.log(`Getting config for quality ${quality}`);
	const client = getCosmosClient();
	const container = client.database('builds').container('config');
	const query = {
		query: `SELECT TOP 1 * FROM c WHERE c.id = @quality`,
		parameters: [
			{ name: '@quality', value: quality }
		]
	};

	return retry(async () => {
		try {
			const { resources } = await container.items.query<Config>(query).fetchAll();
			return !resources || resources.length === 0 ? createDefaultConfig(quality) : resources[0];
		} catch (err: any) {
			if (err && err.code === 409) {
				return createDefaultConfig(quality);
			}
			throw err;
		}
	});
}

interface Asset {
	platform: string;
	type: string;
	url: string;
	mooncakeUrl?: string;
	hash: string;
	sha256hash: string;
	size: number;
	supportsFastUpdate?: boolean;
}

function createOrUpdate(commit: string, quality: string, platform: string, type: string, release: Record<string, any> & { id: string }, asset: Asset, isUpdate: boolean): Promise<void> {
	const client = getCosmosClient();
	const container = client.database('builds').container(quality);
	const updateQuery = {
		query: 'SELECT TOP 1 * FROM c WHERE c.id = @id',
		parameters: [{ name: '@id', value: commit }]
	};

	let updateTries = 0;

	async function update(): Promise<void> {
		updateTries++;
		console.log(`Querying existing documents to update...`);
		const { resources } = await container.items.query<any>(updateQuery).fetchAll();
		if (resources.length !== 1) {
			throw new Error('No documents');
		}

		const existing = resources[0];
		existing.assets = [
			...existing.assets.filter((a: any) => !(a.platform === platform && a.type === type)),
			asset
		];

		if (isUpdate) {
			existing.updates[platform] = type;
		}

		console.log(`Replacing existing document with updated version`);
		try {
			await container.item(existing.id, existing.id).replace(existing);
			console.log('Build successfully updated.');
		} catch (err: any) {
			if (err && err.code === 409 && updateTries < 5) {
				return update();
			}
			throw err;
		}
	}

	return retry(async () => {
		console.log(`Attempting to create document`);
		try {
			await container.items.create(release);
			console.log('Build successfully published.');
		} catch (err: any) {
			if (err && err.code === 409) {
				return update();
			}
			throw err;
		}
	});
}

async function assertContainer(containerClient: ContainerClient): Promise<boolean> {
	let containerResponse = await containerClient.createIfNotExists({ access: 'blob' });
	return containerResponse && !!containerResponse.errorCode;
}

async function uploadBlob(blobClient: BlockBlobClient, file: string): Promise<void> {
	const result = await blobClient.uploadFile(file, {
		blobHTTPHeaders: {
			blobContentType: (mime as unknown as { lookup(p: string): string }).lookup(file),
			blobCacheControl: 'max-age=31536000, public'
		}
	});
	if (result && !result.errorCode) {
		console.log(`Blobs uploaded successfully, response status: ${result?._response?.status}`);
	} else {
		console.error(`Blobs failed to upload, response status: ${result?._response?.status}, errorcode: ${result?.errorCode}`)
	}
}

interface PublishOptions {
	'upload-only': boolean;
}

async function publish(commit: string, quality: string, platform: string, type: string, name: string, version: string, _isUpdate: string, file: string, opts: PublishOptions): Promise<void> {
	const isUpdate = _isUpdate === 'true';

	const queuedBy = process.env['BUILD_QUEUEDBY']!;
	const sourceBranch = process.env['BUILD_SOURCEBRANCH']!;

	console.log('Publishing...');
	console.log('Quality:', quality);
	console.log('Platform:', platform);
	console.log('Type:', type);
	console.log('Name:', name);
	console.log('Version:', version);
	console.log('Commit:', commit);
	console.log('Is Update:', isUpdate);
	console.log('File:', file);

	const stat = await new Promise<fs.Stats>((c, e) => fs.stat(file, (err, stat) => err ? e(err) : c(stat)));
	const size = stat.size;

	console.log('Size:', size);

	const stream = fs.createReadStream(file);
	const sha256hash = await hashStream('sha256', stream);

	console.log('SHA256:', sha256hash);

	const blobName = commit + '/' + name;
	const storageAccount = process.env['AZURE_STORAGE_ACCOUNT_2']!;
	const storageKey = process.env['AZURE_STORAGE_ACCESS_KEY_2']!;
	const connectionString = `DefaultEndpointsProtocol=https;AccountName=${storageAccount};AccountKey=${storageKey};EndpointSuffix=core.windows.net`;

	let blobServiceClient = BlobServiceClient.fromConnectionString(connectionString, {
		retryOptions: {
			maxTries: 20,
			retryPolicyType: StorageRetryPolicyType.EXPONENTIAL
		}
	});

	let containerClient = blobServiceClient.getContainerClient(quality);
	if (await assertContainer(containerClient)) {
		const blobClient = containerClient.getBlockBlobClient(blobName);
		const blobExists = await blobClient.exists();

		if (blobExists) {
			console.log(`Blob ${quality}, ${blobName} already exists, not publishing again.`);
			return;
		}

		console.log('Uploading blobs to Azure storage...');
		await uploadBlob(blobClient, file);
		const config = await getConfig(quality);

		console.log('Quality config:', config);
		const asset: Asset = {
			platform: platform,
			type: type,
			url: `${process.env['AZURE_CDN_URL']}/${quality}/${blobName}`,
			hash: sha256hash,
			sha256hash,
			size
		};

		// Remove this if we ever need to rollback fast updates for windows
		if (/win32/.test(platform)) {
			asset.supportsFastUpdate = true;
		}

		console.log('Asset:', JSON.stringify(asset, null, '  '));

		// {{SQL CARBON EDIT}}
		// Insiders: nightly build from main
		const isReleased = (
			(
				(quality === 'insider' && /^main$|^refs\/heads\/main$/.test(sourceBranch)) ||
				(quality === 'rc1' && /^release\/|^refs\/heads\/release\//.test(sourceBranch))
			) &&
			/Project Collection Service Accounts|Microsoft.VisualStudio.Services.TFS/.test(queuedBy)
		);

		const release = {
			id: commit,
			timestamp: (new Date()).getTime(),
			version,
			isReleased: isReleased,
			sourceBranch,
			queuedBy,
			assets: [] as Array<Asset>,
			updates: {} as any
		};

		if (!opts['upload-only']) {
			release.assets.push(asset);

			if (isUpdate) {
				release.updates[platform] = type;
			}
		}

		await createOrUpdate(commit, quality, platform, type, release, asset, isUpdate);
	}
}

const RETRY_TIMES = 10;
async function retry<T>(fn: () => Promise<T>): Promise<T> {
	for (let run = 1; run <= RETRY_TIMES; run++) {
		try {
			return await fn();
		} catch (err) {
			if (!/ECONNRESET/.test(err.message)) {
				throw err;
			}
			console.log(`Caught error ${err} - ${run}/${RETRY_TIMES}`);
		}
	}

	throw new Error('Retried too many times');
}

function main(): void {
	const commit = process.env['BUILD_SOURCEVERSION'];

	if (!commit) {
		console.warn('Skipping publish due to missing BUILD_SOURCEVERSION');
		return;
	}

	const opts = minimist<PublishOptions>(process.argv.slice(2), {
		boolean: ['upload-only']
	});

	const [quality, platform, type, name, version, _isUpdate, file] = opts._;

	publish(commit, quality, platform, type, name, version, _isUpdate, file, opts).catch(err => {
		console.error(err);
		process.exit(1);
	});
}

main();
