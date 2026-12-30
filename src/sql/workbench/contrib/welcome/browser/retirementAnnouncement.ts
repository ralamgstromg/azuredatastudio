/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IStorageService } from 'vs/platform/storage/common/storage';
import { INotificationService } from 'vs/platform/notification/common/notification';
import { IHostService } from 'vs/workbench/services/host/browser/host';
import { IConfigurationService } from 'vs/platform/configuration/common/configuration';

export class RetirementAnnouncement {

	constructor(
		@IStorageService _storageService: IStorageService,
		@INotificationService _notificationService: INotificationService,
		@IHostService _hostService: IHostService,
		@IConfigurationService _configurationService: IConfigurationService
	) {
		// Disabled: do not show retirement announcement prompt at startup.
	}
}
