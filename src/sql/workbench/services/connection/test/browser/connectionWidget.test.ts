/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the Source EULA. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as DOM from 'vs/base/browser/dom';
import { ConnectionWidget } from 'sql/workbench/services/connection/browser/connectionWidget';
import { ProviderConnectionInfo } from 'sql/platform/connection/common/providerConnectionInfo';
import { TestCapabilitiesService } from 'sql/platform/capabilities/test/common/testCapabilitiesService';
import { ConnectionOptionSpecialType, ServiceOptionType } from 'sql/platform/connection/common/interfaces';
import { TestConfigurationService } from 'sql/platform/connection/test/common/testConfigurationService';
import { TestThemeService } from 'vs/platform/theme/test/common/testThemeService';
import { NullLogService } from 'vs/platform/log/common/log';

/** Options of a file based provider such as SQLite: no user name, password, database or authentication type. */
const fileProviderOptions: any[] = [
	{ name: 'connectionName', displayName: 'Name', specialValueType: ConnectionOptionSpecialType.connectionName, valueType: ServiceOptionType.string },
	{ name: 'server', displayName: 'Database file', specialValueType: ConnectionOptionSpecialType.serverName, valueType: ServiceOptionType.string, isRequired: true }
];

suite('Connection dialog for providers without credentials', () => {
	test('the form can be built, filled in and submitted', async () => {
		const connectionManagementService: any = { getProviderProperties: () => ({ connectionStringOptions: {} }) };
		const callbacks: any = { onSetConnectButton: () => { }, onSetAzureTimeOut: () => { } };
		const accountManagementService: any = { getAccounts: async () => [] };
		const widget = new ConnectionWidget(fileProviderOptions, callbacks, 'SQLITE', new TestThemeService(), {} as any,
			connectionManagementService, accountManagementService, new NullLogService(), {} as any, new TestConfigurationService());
		const container = DOM.$('div');
		const profile: any = { serverName: '/tmp/a.db', connectionName: '', options: {}, azureAccount: null, groupFullName: '' };

		widget.createConnectionWidget(container);
		widget.initDialog(profile);
		widget.handleOnConnecting();
		widget.handleResetConnection();
		const model: any = { options: {}, providerName: 'SQLITE' };
		assert.strictEqual(await widget.connect(model), true);

		assert.strictEqual(model.serverName, '/tmp/a.db');
		assert.strictEqual(model.savePassword, false);
		assert.strictEqual(container.querySelector('.username-row, .password-row'), null);
		widget.dispose();
	});

	test('no password is required and the title has no empty identity', () => {
		const capabilitiesService = new TestCapabilitiesService();
		capabilitiesService.capabilities['SQLITE'] = { connection: { providerId: 'SQLITE', displayName: 'SQLite', connectionOptions: fileProviderOptions } };
		const info = new ProviderConnectionInfo(capabilitiesService, 'SQLITE');
		info.serverName = '/tmp/a.db';

		assert.strictEqual(info.isPasswordRequired(), false);
		assert.strictEqual(info.title, '/tmp/a.db');
	});
});
