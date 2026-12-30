/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';
import * as cp from 'child_process';
const root = fs.realpathSync(path.dirname(path.dirname(__dirname)));

interface FlatDependency {
	readonly name: string;
	readonly version: string;
	readonly path: string;
}

function getNpmProductionDependencies(folderPath: string): FlatDependency[] {
	const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
	const result = cp.spawnSync(npm, ['ls', '--all', '--omit=dev', '--parseable', '--long'], {
		cwd: folderPath,
		encoding: 'utf8',
		shell: true,
		maxBuffer: 50 * 1024 * 1024
	});

	if (result.error || !result.stdout) {
		throw new Error(`Could not run \`npm ls --all --omit=dev --parseable --long\`: ${result.error ?? result.stderr ?? 'empty output'}`);
	}

	const realFolderPath = fs.realpathSync(folderPath);
	const byPath = new Map<string, FlatDependency>();

	for (const line of result.stdout.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed) {
			continue;
		}
		const match = /^(.*?):([^:]+?@[^:]+)(?::.*)?$/.exec(trimmed);
		if (!match) {
			continue;
		}
		const depPath = match[1];
		if (depPath === realFolderPath || depPath === folderPath) {
			continue;
		}
		const pkgSpec = match[2];
		const atIdx = pkgSpec.lastIndexOf('@');
		if (atIdx <= 0) {
			continue;
		}
		const name = pkgSpec.slice(0, atIdx);
		const version = pkgSpec.slice(atIdx + 1);
		if (!byPath.has(depPath)) {
			byPath.set(depPath, { name, version, path: depPath });
		}
	}

	return [...byPath.values()];
}

export function getProductionDependencies(folderPath: string): FlatDependency[] {
	const result: FlatDependency[] = getNpmProductionDependencies(folderPath);

	// Account for distro npm dependencies
	const realFolderPath = fs.realpathSync(folderPath);
	const relativeFolderPath = path.relative(root, realFolderPath);
	const distroPackageJsonPath = `${root}/.build/distro/npm/${relativeFolderPath}/package.json`;

	if (fs.existsSync(distroPackageJsonPath)) {
		const distroPackageJson = JSON.parse(fs.readFileSync(distroPackageJsonPath, 'utf8'));
		const distroDependencyNames = Object.keys(distroPackageJson.dependencies ?? {});

		for (const name of distroDependencyNames) {
			result.push({
				name,
				version: distroPackageJson.dependencies[name],
				path: path.join(realFolderPath, 'node_modules', name)
			});
		}
	}

	return [...new Set(result)];
}

if (require.main === module) {
	console.log(JSON.stringify(getProductionDependencies(root), null, '  '));
}
