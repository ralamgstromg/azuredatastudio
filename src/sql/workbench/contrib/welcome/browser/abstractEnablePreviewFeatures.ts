/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IWorkbenchContribution } from 'vs/workbench/common/contributions';
import { IStorageService } from 'vs/platform/storage/common/storage';
import { INotificationService } from 'vs/platform/notification/common/notification';
import { IConfigurationService } from 'vs/platform/configuration/common/configuration';
import { IHostService } from 'vs/workbench/services/host/browser/host';

export abstract class AbstractEnablePreviewFeatures implements IWorkbenchContribution {

	constructor(
		@IStorageService _storageService: IStorageService,
		@INotificationService _notificationService: INotificationService,
		@IHostService _hostService: IHostService,
		@IConfigurationService _configurationService: IConfigurationService
	) { }

	protected handlePreviewFeatures(): void {
		// Disabled: do not show preview features prompt at startup.
	}

	protected abstract getWindowCount(): Promise<number>;
}
