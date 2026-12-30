/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IWorkbenchContribution } from 'vs/workbench/common/contributions';
import { IStorageService } from 'vs/platform/storage/common/storage';
import { ITelemetryService } from 'vs/platform/telemetry/common/telemetry';
import { IOpenerService } from 'vs/platform/opener/common/opener';
import { INotificationService } from 'vs/platform/notification/common/notification';
import { IProductService } from 'vs/platform/product/common/productService';
import { IHostService } from 'vs/workbench/services/host/browser/host';
import { IEnvironmentService } from 'vs/platform/environment/common/environment';
import { onUnexpectedError } from 'vs/base/common/errors';

export abstract class AbstractTelemetryOptOut implements IWorkbenchContribution {

	constructor(
		@IStorageService _storageService: IStorageService,
		@IOpenerService _openerService: IOpenerService,
		@INotificationService _notificationService: INotificationService,
		@IHostService _hostService: IHostService,
		@ITelemetryService _telemetryService: ITelemetryService,
		@IProductService _productService: IProductService,
		@IEnvironmentService _environmentService: IEnvironmentService
	) {
	}

	protected async handleTelemetryOptOut(): Promise<void> {
		// Telemetry is completely disabled; never prompt the user.
		return;
	}

	protected abstract getWindowCount(): Promise<number>;
}

export class BrowserTelemetryOptOut extends AbstractTelemetryOptOut {

	constructor(
		@IStorageService storageService: IStorageService,
		@IOpenerService openerService: IOpenerService,
		@INotificationService notificationService: INotificationService,
		@IHostService hostService: IHostService,
		@ITelemetryService telemetryService: ITelemetryService,
		@IProductService productService: IProductService,
		@IEnvironmentService environmentService: IEnvironmentService
	) {
		super(storageService, openerService, notificationService, hostService, telemetryService, productService, environmentService);

		this.handleTelemetryOptOut().catch(onUnexpectedError);
	}

	protected async getWindowCount(): Promise<number> {
		return 1;
	}
}
