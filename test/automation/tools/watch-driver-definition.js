/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

'use strict';

const fs = require('fs');
const cp = require('child_process');
const path = require('path');

const copyScript = path.join(__dirname, 'copy-driver-definition.js');
const rootDir = path.join(__dirname, '..');

function runCopy() {
	cp.spawnSync(process.execPath, [copyScript], { stdio: 'inherit' });
}

runCopy();

let timer = null;
fs.watch(rootDir, { recursive: true }, (_eventType, filename) => {
	if (!filename || filename.includes('node_modules') || filename.includes('out')) {
		return;
	}
	if (timer) {
		clearTimeout(timer);
	}
	timer = setTimeout(runCopy, 150);
});
