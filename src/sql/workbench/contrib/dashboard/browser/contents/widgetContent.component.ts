/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import 'vs/css!./widgetContent';

import { ChangeDetectionStrategy, Component, Inject, Input, forwardRef, ViewChild, ViewChildren, QueryList, ChangeDetectorRef, ElementRef, AfterViewInit } from '@angular/core';
import type { GridItemHTMLElement } from 'gridstack';
import { GridStack } from 'sql/base/browser/gridstack';

import { DashboardServiceInterface } from 'sql/workbench/contrib/dashboard/browser/services/dashboardServiceInterface.service';
import { CommonServiceInterface } from 'sql/workbench/services/bootstrap/browser/commonServiceInterface.service';
import { WidgetConfig } from 'sql/workbench/contrib/dashboard/browser/core/dashboardWidget';
import { DashboardWidgetWrapper } from 'sql/workbench/contrib/dashboard/browser/contents/dashboardWidgetWrapper.component';
import { AngularDisposable } from 'sql/base/browser/lifecycle';

import { toDisposable, IDisposable } from 'vs/base/common/lifecycle';
import { ConfigurationTarget } from 'vs/platform/configuration/common/configuration';
import * as objects from 'vs/base/common/objects';
import { Event, Emitter } from 'vs/base/common/event';
import { ScrollableElement } from 'vs/base/browser/ui/scrollbar/scrollableElement';
import { ScrollbarVisibility } from 'vs/base/common/scrollable';
import { getContentHeight, addDisposableListener, EventType } from 'vs/base/browser/dom';

/**
 * Sorting function for dashboard widgets
 * In order of priority;
 * If neither have defined grid positions, they are equivalent
 * If a has a defined grid position and b does not; a should come first
 * If both have defined grid positions and have the same row; the one with the smaller col position should come first
 * If both have defined grid positions but different rows (it doesn't really matter in this case) the lowers row should come first
 */
function configSorter(a, b): number {
	if ((!a.gridItemConfig || !a.gridItemConfig.col)
		&& (!b.gridItemConfig || !b.gridItemConfig.col)) {
		return 0;
	} else if (!a.gridItemConfig || !a.gridItemConfig.col) {
		return 1;
	} else if (!b.gridItemConfig || !b.gridItemConfig.col) {
		return -1;
	} else if (a.gridItemConfig.row === b.gridItemConfig.row) {
		if (a.gridItemConfig.col < b.gridItemConfig.col) {
			return -1;
		}

		if (a.gridItemConfig.col === b.gridItemConfig.col) {
			return 0;
		}

		if (a.gridItemConfig.col > b.gridItemConfig.col) {
			return 1;
		}
	} else {
		if (a.gridItemConfig.row < b.gridItemConfig.row) {
			return -1;
		}

		if (a.gridItemConfig.row === b.gridItemConfig.row) {
			return 0;
		}

		if (a.gridItemConfig.row > b.gridItemConfig.row) {
			return 1;
		}
	}

	return void 0; // this should never be reached
}

@Component({
	standalone: false,
	changeDetection: ChangeDetectionStrategy.Eager,
	selector: 'widget-content',
	templateUrl: decodeURI(require.toUrl('./widgetContent.component.html'))
})
export class WidgetContent extends AngularDisposable implements AfterViewInit {
	@Input() private widgets: WidgetConfig[];
	@Input() private originalConfig: WidgetConfig[];
	@Input() private context: string;
	@Input() private scrollContent = false;

	private _scrollableElement: ScrollableElement;

	private _onResize = new Emitter<void>();
	public readonly onResize: Event<void> = this._onResize.event;

	protected readonly SKELETON_WIDTH = 5;
	// Cells are 250x250 with a 10px margin; widgetContent.css fixes the grid width to match.
	private readonly CELL_SIZE = 270;

	private _editDispose: Array<IDisposable> = [];

	private _grid: GridStack;
	private _editing = false;


	// The grid only exists once `widgets` is set, which can happen after ngAfterViewInit.
	@ViewChild('grid', { read: ElementRef }) set gridElement(element: ElementRef | undefined) {
		if (element && !this._grid) {
			this._grid = GridStack.init({
				column: this.SKELETON_WIDTH,
				cellHeight: this.CELL_SIZE,
				margin: 10,
				mode: 'float', // keep widgets where the configuration places them
				disableDrag: true,
				disableResize: true,
				resizable: { handles: 'e,s,se' }
			}, element.nativeElement);
			this._register(toDisposable(() => this._grid.destroy(false)));
		}
	}
	@ViewChildren(DashboardWidgetWrapper) private _widgets: QueryList<DashboardWidgetWrapper>;
	@ViewChild('scrollable', { read: ElementRef }) private _scrollable: ElementRef;
	@ViewChild('scrollContainer', { read: ElementRef }) private _scrollContainer: ElementRef;

	protected dashboardService: DashboardServiceInterface;
	constructor(
		@Inject(forwardRef(() => CommonServiceInterface)) protected commonService: CommonServiceInterface,
		@Inject(forwardRef(() => ChangeDetectorRef)) protected _cd: ChangeDetectorRef
	) {
		super();
		this.dashboardService = commonService as DashboardServiceInterface;
	}

	ngAfterViewInit() {
		if (this.scrollContent) {
			const container = this._scrollContainer.nativeElement as HTMLElement;
			const scrollable = this._scrollable.nativeElement as HTMLElement;
			container.removeChild(scrollable);

			this._scrollableElement = new ScrollableElement(scrollable, {
				horizontal: ScrollbarVisibility.Hidden,
				vertical: ScrollbarVisibility.Auto,
				useShadows: false
			});

			this._scrollableElement.onScroll(e => {
				scrollable.style.bottom = e.scrollTop + 'px';
			});

			container.appendChild(this._scrollableElement.getDomNode());
			const initalHeight = getContentHeight(scrollable);
			this._scrollableElement.setScrollDimensions({
				scrollHeight: getContentHeight(scrollable),
				height: getContentHeight(container)
			});

			this._register(addDisposableListener(window, EventType.RESIZE, () => {
				this.resetScrollDimensions();
			}));

			// unforunately because of angular rendering behavior we need to do a double check to make sure nothing changed after this point
			setTimeout(() => {
				const currentheight = getContentHeight(scrollable);
				if (initalHeight !== currentheight) {
					this._scrollableElement.setScrollDimensions({
						scrollHeight: currentheight,
						height: getContentHeight(container)
					});
				}
			}, 200);
		}
	}

	public layout() {
		if (this._widgets) {
			this._widgets.forEach(item => {
				item.layout();
			});
		}
		this._grid?.onResize();
		if (this.scrollContent) {
			this.resetScrollDimensions();
		}
	}

	private resetScrollDimensions() {
		if (!this._scrollableElement) {
			return;
		}

		const container = this._scrollContainer.nativeElement as HTMLElement;
		const scrollable = this._scrollable.nativeElement as HTMLElement;

		this._scrollableElement.setScrollDimensions({
			scrollHeight: getContentHeight(scrollable),
			height: getContentHeight(container)
		});
	}

	public refresh(): void {
		if (this._widgets) {
			this._widgets.forEach(item => {
				item.refresh();
			});
		}
	}

	public enableEdit(): void {
		this._editing = !this._editing;
		this._grid.enableMove(this._editing);
		this._grid.enableResize(this._editing);

		if (!this._editing) {
			this._grid.off('resizestop dragstop');
			this._editDispose.forEach(i => i.dispose());
			this._widgets.forEach(i => {
				if (i.id) {
					i.disableEdit();
				}
			});
			this._editDispose = [];
			return;
		}

		this._editDispose.push(this.dashboardService.onDeleteWidget(e => {
			const element = this.gridItems.find(i => i.gridstackNode.id === e);
			if (element) {
				this._grid.removeWidget(element, false); // Angular owns the DOM node
			}

			let index = this.widgets.findIndex(i => i.id === e);
			this.widgets.splice(index, 1);

			index = this.originalConfig.findIndex(i => i.id === e);
			this.originalConfig.splice(index, 1);

			this._rewriteConfig();
			this._cd.detectChanges();
		}));
		this._grid.on('resizestop', (_event, element: GridItemHTMLElement) => {
			this._onResize.fire();
			const node = element.gridstackNode;
			const config = this.originalConfig.find(i => i.id === node.id);

			if (!config.gridItemConfig) {
				config.gridItemConfig = {};
			}
			config.gridItemConfig.sizex = node.w;
			config.gridItemConfig.sizey = node.h;

			this._widgets.find(i => i.id === node.id).layout();
			this._rewriteConfig();
			this.resetScrollDimensions();
		});
		this._grid.on('dragstop', (_event, element: GridItemHTMLElement) => {
			this._onResize.fire();
			const draggedId = element.gridstackNode.id;
			this.gridItems.forEach(({ gridstackNode: node }) => {
				const config = this.originalConfig.find(j => j.id === node.id);
				if ((config.gridItemConfig && config.gridItemConfig.col) || config.id === draggedId) {
					if (!config.gridItemConfig) {
						config.gridItemConfig = {};
					}
					// the configuration is 1-based, the grid is 0-based
					config.gridItemConfig.col = node.x + 1;
					config.gridItemConfig.row = node.y + 1;
				}
			});
			this.originalConfig.sort(configSorter);

			this._rewriteConfig();
			this.resetScrollDimensions();
		});
		this._widgets.forEach(i => {
			if (i.id) {
				i.enableEdit();
			}
		});
	}

	private get gridItems(): GridItemHTMLElement[] {
		return this._grid.getGridItems();
	}

	private _rewriteConfig(): void {
		const writeableConfig = objects.deepClone(this.originalConfig);

		writeableConfig.forEach(i => {
			delete i.id;
		});
		const target: ConfigurationTarget = ConfigurationTarget.USER;
		this.dashboardService.writeSettings([this.context, 'widgets'].join('.'), writeableConfig, target);
	}
}
