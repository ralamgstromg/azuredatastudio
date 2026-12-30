/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the Source EULA. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type * as types from 'gridstack';
import gridstackModule = require('gridstack');

// The AMD loader resolves "gridstack" to dist/gridstack-all.js, whose export is the class itself
// rather than a namespace with a `GridStack` member.
export const GridStack = gridstackModule as unknown as typeof types.GridStack;
export type GridStack = types.GridStack;
