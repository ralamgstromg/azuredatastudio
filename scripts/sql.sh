#!/usr/bin/env bash

set -e

if [[ "$OSTYPE" == "darwin"* ]]; then
	realpath() { [[ $1 = /* ]] && echo "$1" || echo "$PWD/${1#./}"; }
	ROOT=$(dirname $(dirname $(realpath "$0")))
else
	ROOT=$(dirname $(dirname $(readlink -f $0)))
fi

function code() {
	cd $ROOT

	if [[ "$OSTYPE" == "darwin"* ]]; then
		NAME=`node -p "require('./product.json').nameLong"`
		CODE="./.build/electron/$NAME.app/Contents/MacOS/Electron"
	else
		NAME=`node -p "require('./product.json').applicationName"`
		CODE=".build/electron/$NAME"
	fi

	INTENDED_VERSION="v`node -p "require('./package.json').electronVersion"`"
	INSTALLED_VERSION=`cat .build/electron/version 2> /dev/null`

	# Node modules
	test -d node_modules || ./scripts/npm.sh install

	# Get electron
	npm run electron

	# Sync built-in extensions
	node build/lib/builtInExtensions.js

	# Build
	test -d out || ./node_modules/.bin/gulp compile --max_old_space_size=8192

	# Configuration
	export NODE_ENV=development
	export VSCODE_DEV=1
	export VSCODE_CLI=1
	export ELECTRON_ENABLE_LOGGING=1
	export ELECTRON_ENABLE_STACK_DUMPING=1

	# Launch Code
	EXTRA_ARGS=()
	if [[ -n "${WAYLAND_DISPLAY:-}" ]]; then
		EXTRA_ARGS+=(--disable-features=Vulkan)
	fi
	# Azure Monitor's tools service needs OpenSSL 1.1; remove this line to enable the extension again.
	EXTRA_ARGS+=(--disable-extension=Microsoft.azuremonitor)

	exec "$CODE" . "${EXTRA_ARGS[@]}" "$@" --remote-debugging-port=9222
}

code "$@"
