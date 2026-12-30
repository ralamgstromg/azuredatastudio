/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';

interface ZipEntry {
	fileName: string;
}

interface ZipFile {
	readEntry(): void;
	openReadStream(entry: ZipEntry, cb: (err: Error | null, stream: NodeJS.ReadableStream) => void): void;
	on(event: 'entry', listener: (entry: ZipEntry) => void): void;
	on(event: 'end', listener: () => void): void;
	on(event: 'error', listener: (err: Error) => void): void;
}

interface YauzlLike {
	open(zipPath: string, opts: { lazyEntries: boolean }, cb: (err: Error | null, zipfile: ZipFile) => void): void;
}

/**
 * Safely extract a zip archive using yauzl with Zip-Slip path traversal protection.
 */
export async function extractZip(zipPath: string, opts: { dir: string }): Promise<void> {
	const yauzl: YauzlLike = require('yauzl');
	const destRoot = path.resolve(opts.dir);
	fs.mkdirSync(destRoot, { recursive: true });

	await new Promise<void>((resolve, reject) => {
		yauzl.open(zipPath, { lazyEntries: true }, (err, zipfile) => {
			if (err) {
				return reject(err);
			}
			zipfile.readEntry();
			zipfile.on('entry', (entry) => {
				const targetPath = path.resolve(destRoot, entry.fileName);
				if (targetPath !== destRoot && !targetPath.startsWith(destRoot + path.sep)) {
					return reject(new Error(`Zip path traversal detected: ${entry.fileName}`));
				}
				if (/\/$/.test(entry.fileName)) {
					fs.mkdirSync(targetPath, { recursive: true });
					zipfile.readEntry();
					return;
				}
				fs.mkdirSync(path.dirname(targetPath), { recursive: true });
				zipfile.openReadStream(entry, (streamErr, readStream) => {
					if (streamErr) {
						return reject(streamErr);
					}
					const writeStream = fs.createWriteStream(targetPath);
					writeStream.on('error', reject);
					writeStream.on('finish', () => zipfile.readEntry());
					readStream.on('error', reject);
					readStream.pipe(writeStream);
				});
			});
			zipfile.on('end', resolve);
			zipfile.on('error', reject);
		});
	});
}
