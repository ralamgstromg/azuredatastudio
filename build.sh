#!/usr/bin/env bash
#---------------------------------------------------------------------------------------------
#  Copyright (c) Microsoft Corporation. All rights reserved.
#  Licensed under the MIT License. See License.txt in the project root for license information.
#---------------------------------------------------------------------------------------------
# Production build script for Azure Data Studio.
# Produces distributable binaries for Linux, macOS, and Windows with all 5 default DB engines:
# SQL Server (mssql), PostgreSQL (built-in), MySQL (mysql), DuckDB (duckdb), SQLite (sqlite).

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PARENT_DIR="$(dirname "$ROOT_DIR")"
cd "$ROOT_DIR"

TARGET_OS=""
TARGET_ARCH="x64"
FORMAT="all"
SKIP_COMPILE=false
CLEAN=false

usage() {
	cat <<'EOF'
Uso: ./build.sh [opciones]

Opciones:
  --os <linux|macos|windows|all>     Sistema operativo destino (por defecto: host actual).
  --arch <x64|arm64|all>             Arquitectura destino (por defecto: x64).
  --format <all|archive|installer>   Tipo de artefactos (por defecto: all).
  --skip-compile                     Omite la fase de compilacion y minificacion previa.
  --clean                            Limpia dist/ antes de empaquetar.
  -h, --help                         Muestra esta ayuda.
EOF
}

while [ $# -gt 0 ]; do
	case "$1" in
		--os) TARGET_OS="${2:-}"; shift 2 ;;
		--arch) TARGET_ARCH="${2:-}"; shift 2 ;;
		--format) FORMAT="${2:-}"; shift 2 ;;
		--skip-compile) SKIP_COMPILE=true; shift ;;
		--clean) CLEAN=true; shift ;;
		-h|--help) usage; exit 0 ;;
		*) echo "Error: opcion desconocida '$1'" >&2; usage; exit 1 ;;
	esac
done

info() { printf '\033[1;34m[INFO]\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m[ OK ]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[WARN]\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m[FAIL]\033[0m %s\n' "$*" >&2; }

detect_host_os() {
	case "$(uname -s)" in
		Linux*)  echo "linux" ;;
		Darwin*) echo "macos" ;;
		MINGW*|MSYS*|CYGWIN*) echo "windows" ;;
		*) echo "linux" ;;
	esac
}

HOST_OS="$(detect_host_os)"
if [ -z "$TARGET_OS" ]; then
	TARGET_OS="$HOST_OS"
fi

case "$TARGET_OS" in
	linux|macos|windows|all) ;;
	*) fail "Valor invalido para --os: $TARGET_OS"; exit 1 ;;
esac

case "$TARGET_ARCH" in
	x64|arm64|all) ;;
	*) fail "Valor invalido para --arch: $TARGET_ARCH"; exit 1 ;;
esac

case "$FORMAT" in
	all|archive|installer) ;;
	*) fail "Valor invalido para --format: $FORMAT"; exit 1 ;;
esac

VERSION="$(node -p "require('./package.json').version")"
DIST_DIR="$ROOT_DIR/dist/$VERSION"
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=8192}"

if [ "$CLEAN" = true ]; then
	info "Limpiando directorio dist/..."
	rm -rf "$ROOT_DIR/dist"
fi
mkdir -p "$DIST_DIR"

OS_LIST=()
if [ "$TARGET_OS" = "all" ]; then
	OS_LIST=(linux macos windows)
else
	OS_LIST=("$TARGET_OS")
fi

ARCH_LIST=()
if [ "$TARGET_ARCH" = "all" ]; then
	ARCH_LIST=(x64 arm64)
else
	ARCH_LIST=("$TARGET_ARCH")
fi

verify_db_engines() {
	info "Verificando soporte de los 5 motores de BD..."
	local missing=0
	for ext in mssql mysql duckdb sqlite ai-agents; do
		if [ -f "$ROOT_DIR/extensions/$ext/package.json" ]; then
			ok "Extension integrada: $ext"
		else
			fail "Falta extension integrada: extensions/$ext/package.json"
			missing=$((missing + 1))
		fi
	done
	if [ -f "$ROOT_DIR/.build/builtInExtensions/Microsoft.azuredatastudio-postgresql/package.json" ]; then
		ok "Extension built-in descargada: Microsoft.azuredatastudio-postgresql"
	else
		warn "Microsoft.azuredatastudio-postgresql no esta en .build/builtInExtensions; se intentara descargar."
		npm run download-builtin-extensions
	fi
	if [ "$missing" -gt 0 ]; then
		fail "Faltan extensiones de BD requeridas."
		exit 1
	fi
}

verify_db_engines

if [ "$SKIP_COMPILE" = false ]; then
	info "Compilando build/, extensiones y cliente minificado..."
	npm --prefix build run compile
	npm --prefix extensions/mysql run compile
	npm --prefix extensions/duckdb run compile
	npm --prefix extensions/sqlite run compile
	npm --prefix extensions/ai-agents run compile
	npm run compile-build
	npm run compile-extensions-build
	npm run minify-vscode
	ok "Compilacion de produccion completada."
else
	warn "Compilacion previa omitida (--skip-compile)."
fi

package_target() {
	local os="$1"
	local arch="$2"
	local out_dir="$DIST_DIR/${os}-${arch}"
	mkdir -p "$out_dir"

	if [ "$os" != "$HOST_OS" ]; then
		warn "Compilacion cruzada detectada (host=$HOST_OS -> target=$os/$arch). Los modulos nativos (.node) requieren compilacion en host nativo o matriz CI para compatibilidad binaria completa."
	fi

	case "$os" in
		linux)
			info "Empaquetando Linux ($arch)..."
			npx gulp "vscode-linux-${arch}-min-ci"
			local src_dir="$PARENT_DIR/azuredatastudio-linux-${arch}"
			if [ "$FORMAT" = "all" ] || [ "$FORMAT" = "archive" ]; then
				tar -czf "$out_dir/azuredatastudio-${VERSION}-linux-${arch}.tar.gz" -C "$PARENT_DIR" "azuredatastudio-linux-${arch}"
				ok "Generado: $out_dir/azuredatastudio-${VERSION}-linux-${arch}.tar.gz"
			fi
			if [ "$FORMAT" = "all" ] || [ "$FORMAT" = "installer" ]; then
				if command -v dpkg-deb >/dev/null 2>&1; then
					npx gulp "vscode-linux-${arch}-build-deb" || warn "No se pudo generar .deb para $arch"
					find "$ROOT_DIR/.build/linux/deb" -name '*.deb' -exec cp {} "$out_dir/" \; 2>/dev/null || true
				else
					warn "dpkg-deb no instalado; omitiendo paquete .deb"
				fi
				if command -v rpmbuild >/dev/null 2>&1; then
					npx gulp "vscode-linux-${arch}-build-rpm" || warn "No se pudo generar .rpm para $arch"
					find "$ROOT_DIR/.build/linux/rpm" -name '*.rpm' -exec cp {} "$out_dir/" \; 2>/dev/null || true
				else
					warn "rpmbuild no instalado; omitiendo paquete .rpm"
				fi
			fi
			[ -d "$src_dir" ] && ok "Bundle Linux disponible en $src_dir"
			;;
		macos)
			info "Empaquetando macOS ($arch)..."
			npx gulp "vscode-darwin-${arch}-min-ci"
			local src_dir="$PARENT_DIR/azuredatastudio-darwin-${arch}"
			if [ "$FORMAT" = "all" ] || [ "$FORMAT" = "archive" ]; then
				if command -v zip >/dev/null 2>&1 && [ -d "$src_dir" ]; then
					(cd "$PARENT_DIR" && zip -r -y "$out_dir/azuredatastudio-${VERSION}-darwin-${arch}.zip" "azuredatastudio-darwin-${arch}")
					ok "Generado: $out_dir/azuredatastudio-${VERSION}-darwin-${arch}.zip"
				fi
			fi
			if [ "$FORMAT" = "all" ] || [ "$FORMAT" = "installer" ]; then
				if [ "$HOST_OS" = "macos" ] && command -v hdiutil >/dev/null 2>&1 && [ -d "$src_dir" ]; then
					hdiutil create -volname "Azure Data Studio" -srcfolder "$src_dir" -ov -format UDZO "$out_dir/azuredatastudio-${VERSION}-darwin-${arch}.dmg"
					ok "Generado: $out_dir/azuredatastudio-${VERSION}-darwin-${arch}.dmg"
				else
					warn "Generacion de .dmg requiere host macOS con hdiutil."
				fi
			fi
			;;
		windows)
			info "Empaquetando Windows ($arch)..."
			npx gulp "vscode-win32-${arch}-min-ci"
			if [ "$FORMAT" = "all" ] || [ "$FORMAT" = "archive" ]; then
				npx gulp "vscode-win32-${arch}-archive" || warn "No se pudo generar archive win32-$arch"
				find "$ROOT_DIR/.build/win32-${arch}/archive" -name '*.zip' -exec cp {} "$out_dir/" \; 2>/dev/null || true
			fi
			if [ "$FORMAT" = "all" ] || [ "$FORMAT" = "installer" ]; then
				if [ "$HOST_OS" = "windows" ] || command -v wine >/dev/null 2>&1; then
					npx gulp "vscode-win32-${arch}-user-setup" || warn "No se pudo generar instalador Inno Setup para win32-$arch"
					find "$ROOT_DIR/.build/win32-${arch}/user-setup" -name '*.exe' -exec cp {} "$out_dir/" \; 2>/dev/null || true
				else
					warn "Instalador .exe requiere host Windows o wine con Inno Setup."
				fi
			fi
			;;
	esac
}

for os in "${OS_LIST[@]}"; do
	for arch in "${ARCH_LIST[@]}"; do
		package_target "$os" "$arch"
	done
done

info "Generando checksums SHA256..."
SUM_FILE="$DIST_DIR/SHA256SUMS.txt"
: > "$SUM_FILE"
if command -v sha256sum >/dev/null 2>&1; then
	find "$DIST_DIR" -type f ! -name 'SHA256SUMS.txt' | sort | while read -r f; do
		sha256sum "$f" >> "$SUM_FILE"
	done
elif command -v shasum >/dev/null 2>&1; then
	find "$DIST_DIR" -type f ! -name 'SHA256SUMS.txt' | sort | while read -r f; do
		shasum -a 256 "$f" >> "$SUM_FILE"
	done
fi

ok "Artefactos consolidados en: $DIST_DIR"
[ -s "$SUM_FILE" ] && ok "Checksums guardados en: $SUM_FILE"
