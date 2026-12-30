/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import PieChart from './pieChart.component';
import { ChangeDetectorRef, Inject, forwardRef, Component, ChangeDetectionStrategy } from '@angular/core';
import { IThemeService } from 'vs/platform/theme/common/themeService';
import { ChartType } from 'sql/workbench/contrib/charts/browser/interfaces';
import { IAdsTelemetryService } from 'sql/platform/telemetry/common/telemetry';

// Angular does not inherit the decorator: without its own, the base class is instantiated.
@Component({
	standalone: false,
	changeDetection: ChangeDetectionStrategy.Eager,
	host: { class: 'doughnut-chart' }, // also keeps the generated component id unique
	templateUrl: decodeURI(require.toUrl('../chartInsight.component.html'))
})
export default class DoughnutChart extends PieChart {
	protected override readonly chartType: ChartType = ChartType.Doughnut;

	constructor(
		@Inject(forwardRef(() => ChangeDetectorRef)) _changeRef: ChangeDetectorRef,
		@Inject(IThemeService) themeService: IThemeService,
		@Inject(IAdsTelemetryService) telemetryService: IAdsTelemetryService
	) {
		super(_changeRef, themeService, telemetryService);
	}
}
