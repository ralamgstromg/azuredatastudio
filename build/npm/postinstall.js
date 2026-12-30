/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');
const { dirs } = require('./dirs');
const { setupBuildYarnrc } = require('./setupBuildYarnrc');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const root = path.dirname(path.dirname(__dirname));
const skipExtensionsInstall = process.env['VSCODE_SKIP_EXTENSIONS_INSTALL'] === '1' || process.env['VSCODE_SKIP_EXTENSIONS_INSTALL'] === 'true';

function run(command, args, opts) {
	console.log('$ ' + command + ' ' + args.join(' '));

	const result = cp.spawnSync(command, args, opts);

	if (result.error) {
		console.error(`ERR Failed to spawn process: ${result.error}`);
		process.exit(1);
	} else if (result.status !== 0) {
		console.error(`ERR Process exited with code: ${result.status}`);
		process.exit(result.status);
	}
}

/**
 * @param {string} dir
 * @param {*} [opts]
 */
function npmInstall(dir, opts) {
	opts = {
		env: { ...process.env },
		...(opts ?? {}),
		cwd: dir,
		stdio: 'inherit',
		shell: true
	};

	let original = [];
	try {
		const raw = process.env['npm_config_argv'];
		if (raw) {
			const argv = JSON.parse(raw);
			original = Array.isArray(argv.original) ? argv.original : [];
		}
	} catch {
		original = [];
	}

	const args = ['install', '--no-audit', '--no-fund'];
	if (original.includes('--ignore-optional') || process.env['npm_config_ignore_optional'] === 'true') {
		args.push('--omit=optional');
	}
	if (original.includes('--legacy-peer-deps') || process.env['npm_config_legacy_peer_deps'] === 'true') {
		args.push('--legacy-peer-deps');
	}
	if (opts.ignoreEngines) {
		delete opts.ignoreEngines;
	}

	if (process.env['VSCODE_REMOTE_DEPENDENCIES_CONTAINER_NAME'] && /^(.build\/distro\/npm\/)?remote$/.test(dir)) {
		const userinfo = os.userInfo();
		console.log(`Installing dependencies in ${dir} inside container ${process.env['VSCODE_REMOTE_DEPENDENCIES_CONTAINER_NAME']}...`);

		opts.cwd = root;
		if (process.env['npm_config_arch'] === 'arm64') {
			run('sudo', ['docker', 'run', '--rm', '--privileged', 'multiarch/qemu-user-static', '--reset', '-p', 'yes'], opts);
		}
		run('sudo', ['docker', 'run', '-e', 'GITHUB_TOKEN', '-e', 'npm_config_arch', '-v', `${process.env['VSCODE_HOST_MOUNT']}:/root/vscode`, '-v', `${process.env['VSCODE_HOST_MOUNT']}/.build/.netrc:/root/.netrc`, process.env['VSCODE_REMOTE_DEPENDENCIES_CONTAINER_NAME'], 'npm', '--prefix', dir, ...args], opts);
		run('sudo', ['chown', '-R', `${userinfo.uid}:${userinfo.gid}`, `${dir}/node_modules`], opts);
	} else {
		console.log(`Installing dependencies in ${dir}...`);
		run(npm, args, opts);
	}
}

for (let dir of dirs) {

	if (dir === '') {
		// `npm install` already executed in root
		continue;
	}

	if (skipExtensionsInstall && dir !== 'build') {
		continue;
	}

	if (/^.build\/distro\/npm(\/?)/.test(dir)) {
		const ossPath = path.relative('.build/distro/npm', dir);
		const ossNpmRc = path.join(ossPath, '.npmrc');
		const ossYarnRc = path.join(ossPath, '.yarnrc');

		if (fs.existsSync(ossNpmRc)) {
			fs.cpSync(ossNpmRc, path.join(dir, '.npmrc'));
		}
		if (fs.existsSync(ossYarnRc)) {
			fs.cpSync(ossYarnRc, path.join(dir, '.yarnrc'));
		}
	}

	if (/^(.build\/distro\/npm\/)?remote/.test(dir) && process.platform === 'win32' && (process.arch === 'arm64' || process.env['npm_config_arch'] === 'arm64')) {
		// windows arm: do not execute `npm` on remote folder
		continue;
	}

	if (dir === 'build') {
		setupBuildYarnrc();
		npmInstall('build');
		continue;
	}

	let opts;

	if (/^(.build\/distro\/npm\/)?remote$/.test(dir)) {
		// node modules used by vscode server
		const env = { ...process.env };
		if (process.env['VSCODE_REMOTE_CC']) { env['CC'] = process.env['VSCODE_REMOTE_CC']; }
		if (process.env['VSCODE_REMOTE_CXX']) { env['CXX'] = process.env['VSCODE_REMOTE_CXX']; }
		if (process.env['CXXFLAGS']) { delete env['CXXFLAGS']; }
		if (process.env['CFLAGS']) { delete env['CFLAGS']; }
		if (process.env['LDFLAGS']) { delete env['LDFLAGS']; }
		if (process.env['VSCODE_REMOTE_NODE_GYP']) { env['npm_config_node_gyp'] = process.env['VSCODE_REMOTE_NODE_GYP']; }

		opts = { env };
	} else if (/^extensions\//.test(dir)) {
		opts = { ignoreEngines: true };
	}

	npmInstall(dir, opts);
}

try {
	cp.execSync('git config pull.rebase merges');
	cp.execSync('git config blame.ignoreRevsFile .git-blame-ignore');
} catch {
	// Ignore git config failures in read-only or non-git environments
}
