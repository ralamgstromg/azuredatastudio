/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
define(['require', 'exports'], function (require) {
	const jquerylib = require.__$__nodeRequire('jquery');

	// Compatibility shims for slickgrid's bundled jquery-ui-1.9.2 with jQuery 4.x
	if (typeof jquerylib.isFunction !== 'function') {
		jquerylib.isFunction = fn => typeof fn === 'function';
	}
	if (typeof jquerylib.isArray !== 'function') {
		jquerylib.isArray = Array.isArray;
	}
	if (typeof jquerylib.trim !== 'function') {
		jquerylib.trim = text => (text == null ? '' : String(text).trim());
	}
	if (typeof jquerylib.isNumeric !== 'function') {
		jquerylib.isNumeric = obj => !Array.isArray(obj) && (obj - parseFloat(obj) + 1) >= 0;
	}
	if (typeof jquerylib.type !== 'function') {
		jquerylib.type = obj => (obj == null ? String(obj) : Object.prototype.toString.call(obj).slice(8, -1).toLowerCase());
	}

	window['jQuery'] = jquerylib;
	window['$'] = jquerylib;

	require.__$__nodeRequire('slickgrid/lib/jquery.event.drag-2.3.0');
	require.__$__nodeRequire('slickgrid/lib/jquery-ui-1.9.2');
	require.__$__nodeRequire('slickgrid/slick.core');
	require.__$__nodeRequire('slickgrid/slick.grid');
	require.__$__nodeRequire('slickgrid/slick.editors');
	require.__$__nodeRequire('slickgrid/slick.dataview');
	require.__$__nodeRequire('slickgrid/plugins/slick.cellrangedecorator');
	require.__$__nodeRequire('reflect-metadata');
	// VS Code uses an AMD loader for its own files (and ours) but Node.JS normally uses commonjs. For modules that
	// support UMD this may cause some issues since it will appear to them that AMD exists and so depending on the order
	// they check support for the two types they may end up using either commonjs or AMD. If commonjs is first this is
	// the expected method and so nothing needs to be done - but if it's AMD then the VS Code loader will throw an error
	// (Can only have one anonymous define call per script file) since it only expects to be loading its own files.

	// In order to make packages like zone.js load correctly we need to temporarily set AMD to false so that the modules
	// load using commonjs before continuing.
	const amd = define.amd;
	define.amd = false;
	require.__$__nodeRequire('html-to-image/dist/html-to-image.js');
	require.__$__nodeRequire('chart.js');
	require.__$__nodeRequire('gridstack/dist/gridstack-all');
	require.__$__nodeRequire('@angular/compiler');
	// zone.js 0.16 rethrows unhandled rejections unwrapped by default, then fails to report them
	// ("Failed to construct 'PromiseRejectionEvent'"), hiding the original error.
	window['__zone_symbol__DISABLE_WRAPPING_UNCAUGHT_PROMISE_REJECTION'] = false;
	require.__$__nodeRequire('zone.js');
	require.__$__nodeRequire('zone.js/plugins/zone-error');
	define.amd = amd;

	window['Zone']['__zone_symbol__ignoreConsoleErrorUncaughtError'] = true;
	window['Zone']['__zone_symbol__unhandledPromiseRejectionHandler'] = e => setImmediate(() => {
		window.dispatchEvent(new PromiseRejectionEvent('unhandledrejection', e));
	}); // let window handle this

});
