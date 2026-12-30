/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { INotificationService } from 'vs/platform/notification/common/notification';
import { IClipboardService as vsIClipboardService } from 'vs/platform/clipboard/common/clipboardService';
import { BrowserClipboardService } from 'sql/platform/clipboard/browser/clipboardService';
import { clipboard, nativeImage } from 'electron';

export class ClipboardService extends BrowserClipboardService {

	constructor(
		@vsIClipboardService _vsClipboardService: vsIClipboardService,
		@INotificationService _notificationService: INotificationService
	) {
		super(_vsClipboardService, _notificationService);
	}

	/**
	 * Writes the input image as a dataurl to the clipboard
	 */
	override async writeImageDataUrl(data: string): Promise<void> {
		const image = nativeImage.createFromDataURL(data);
		const png = image.toPNG();
		const blob = new Blob([png as BlobPart], { type: 'image/png' });
		await clipboard.write([new ClipboardItem({ 'image/png': blob }) as any]);
	}
}
