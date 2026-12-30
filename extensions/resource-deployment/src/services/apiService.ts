/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as azurecore from 'azurecore';
import * as vscode from 'vscode';

export interface IApiService {
	readonly azurecoreApi: azurecore.IExtension;
}

class ApiService implements IApiService {
	constructor() { }
	public get azurecoreApi() { return vscode.extensions.getExtension(azurecore.extension.name)?.exports; }
}

export const apiService: IApiService = new ApiService();
