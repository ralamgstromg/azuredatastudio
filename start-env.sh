#!/usr/bin/env bash
#---------------------------------------------------------------------------------------------
#  Copyright (c) Microsoft Corporation. All rights reserved.
#  Licensed under the MIT License. See License.txt in the project root for license information.
#---------------------------------------------------------------------------------------------
# Unified bootstrap script for Azure Data Studio development environment.
# Validates prerequisites, installs npm dependencies (with --legacy-peer-deps),
# approves required native scripts (npm 12+), downloads Electron and built-in DB extensions,
# and compiles build/, custom extensions (MySQL, DuckDB, SQLite, AI Agents), and full client.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

CHECK_ONLY=false
SKIP_COMPILE=false
SKIP_BUILTIN_EXT=false
SKIP_ELECTRON=false
WITH_DB_CLIS=false
WITH_AI_CLIS=false

usage() {
	cat <<'EOF'
Uso: ./start-env.sh [opciones]

Opciones:
  --check-only        Solo valida prerrequisitos y herramientas sin instalar ni compilar.
  --skip-compile      Omite la compilacion inicial (build/, extensiones y out/).
  --skip-builtin-ext  Omite la descarga de extensiones built-in (ej. PostgreSQL).
  --skip-electron     Omite la descarga del binario de Electron (.build/electron/).
  --with-db-clis      Verifica clientes CLI de BD (sqlcmd, psql, mysql, duckdb, sqlite3).
  --with-ai-clis      Verifica clientes CLI de IA (claude, agy, codex, ollama).
  --with-all-clis     Equivale a --with-db-clis --with-ai-clis.
  -h, --help          Muestra esta ayuda.
EOF
}

for arg in "$@"; do
	case "$arg" in
		--check-only) CHECK_ONLY=true ;;
		--skip-compile) SKIP_COMPILE=true ;;
		--skip-builtin-ext) SKIP_BUILTIN_EXT=true ;;
		--skip-electron) SKIP_ELECTRON=true ;;
		--with-db-clis) WITH_DB_CLIS=true ;;
		--with-ai-clis) WITH_AI_CLIS=true ;;
		--with-all-clis) WITH_DB_CLIS=true; WITH_AI_CLIS=true ;;
		-h|--help) usage; exit 0 ;;
		*) echo "Error: opcion desconocida '$arg'" >&2; usage; exit 1 ;;
	esac
done

info()  { printf '\033[1;34m[INFO]\033[0m %s\n' "$*"; }
ok()    { printf '\033[1;32m[ OK ]\033[0m %s\n' "$*"; }
warn()  { printf '\033[1;33m[WARN]\033[0m %s\n' "$*"; }
fail()  { printf '\033[1;31m[FAIL]\033[0m %s\n' "$*" >&2; }

MISSING=0

check_cmd() {
	local cmd="$1"
	local label="${2:-$1}"
	if command -v "$cmd" >/dev/null 2>&1; then
		ok "$label: $(command -v "$cmd")"
	else
		fail "$label no encontrado en PATH"
		MISSING=$((MISSING + 1))
	fi
}

info "1/6 Validando prerrequisitos del sistema..."
check_cmd git "Git"
check_cmd node "Node.js"
check_cmd npm "npm"
check_cmd python3 "Python 3"
check_cmd make "make"
if command -v g++ >/dev/null 2>&1; then
	ok "Compilador C++: $(command -v g++)"
elif command -v clang++ >/dev/null 2>&1; then
	ok "Compilador C++: $(command -v clang++)"
else
	fail "Compilador C++ (g++ o clang++) no encontrado"
	MISSING=$((MISSING + 1))
fi
check_cmd pkg-config "pkg-config"

if command -v node >/dev/null 2>&1; then
	NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
	if [ "$NODE_MAJOR" -lt 20 ]; then
		fail "Se requiere Node.js >= 20 (actual: $(node -v))"
		MISSING=$((MISSING + 1))
	else
		ok "Version Node.js compatible: $(node -v)"
	fi
fi

if command -v npm >/dev/null 2>&1; then
	NPM_MAJOR="$(npm -v | cut -d. -f1)"
	if [ "$NPM_MAJOR" -lt 12 ]; then
		warn "Se recomienda npm >= 12 (actual: $(npm -v))"
	else
		ok "Version npm compatible: $(npm -v)"
	fi
fi

OS_NAME="$(uname -s)"
if [ "$OS_NAME" = "Linux" ]; then
	info "Sistema detectado: Linux"
	if command -v apt-get >/dev/null 2>&1; then
		PKG_HINT="sudo apt-get install -y libx11-dev libxkbfile-dev libsecret-1-dev libkrb5-dev libgtk-3-dev libnss3 libgbm1 libasound2"
	elif command -v dnf >/dev/null 2>&1; then
		PKG_HINT="sudo dnf install -y libX11-devel libxkbfile-devel libsecret-devel krb5-devel gtk3-devel nss mesa-libgbm alsa-lib"
	elif command -v pacman >/dev/null 2>&1; then
		PKG_HINT="sudo pacman -S --needed libx11 libxkbfile libsecret krb5 gtk3 nss mesa alsa-lib"
	else
		PKG_HINT="Instala las librerias de desarrollo: x11, xkbfile, libsecret, krb5, gtk3, nss, gbm, alsa"
	fi
	for lib in x11 xkbfile libsecret-1 krb5; do
		if pkg-config --exists "$lib" 2>/dev/null; then
			ok "Libreria nativa: $lib"
		else
			warn "Libreria nativa no detectada por pkg-config: $lib"
		fi
	done
	info "Si faltan librerias nativas ejecuta: $PKG_HINT"
elif [ "$OS_NAME" = "Darwin" ]; then
	info "Sistema detectado: macOS"
	if xcode-select -p >/dev/null 2>&1; then
		ok "Xcode Command Line Tools instalado"
	else
		fail "Instala Xcode Command Line Tools: xcode-select --install"
		MISSING=$((MISSING + 1))
	fi
fi

if [ "$WITH_DB_CLIS" = true ]; then
	info "Verificando clientes CLI para los 5 motores de BD..."
	for cli in sqlcmd psql mysql duckdb sqlite3; do
		if command -v "$cli" >/dev/null 2>&1; then
			ok "CLI BD: $cli ($(command -v "$cli"))"
		else
			warn "CLI BD opcional no instalado: $cli"
		fi
	done
fi

if [ "$WITH_AI_CLIS" = true ]; then
	info "Verificando clientes CLI de Agentes de IA..."
	for cli in claude agy codex ollama; do
		if command -v "$cli" >/dev/null 2>&1; then
			ok "CLI IA: $cli ($(command -v "$cli"))"
		else
			warn "CLI IA opcional no instalado: $cli"
		fi
	done
fi

if [ "$CHECK_ONLY" = true ]; then
	if [ "$MISSING" -gt 0 ]; then
		fail "Faltan $MISSING prerrequisito(s) obligatorio(s)."
		exit 1
	fi
	ok "Todos los prerrequisitos basicos estan listos."
	exit 0
fi

if [ "$MISSING" -gt 0 ]; then
	fail "Faltan $MISSING prerrequisito(s) obligatorio(s). Instalalos antes de continuar."
	exit 1
fi

info "2/6 Instalando paquetes npm (root, build, extensions y motores BD)..."
# Skip legacy extension postinstall downloads (e.g. admin-tool-ext-win hits retired blob storage HTTP 403);
# extensions/ and the 5 default DB engines are installed explicitly below.
VSCODE_SKIP_EXTENSIONS_INSTALL=1 npm install --legacy-peer-deps
npm --prefix build install --legacy-peer-deps
npm --prefix extensions install --legacy-peer-deps
for ext_dir in extensions/postgresql extensions/mysql extensions/duckdb extensions/sqlite; do
	if [ -f "$ext_dir/package.json" ]; then
		info "  -> $ext_dir"
		npm --prefix "$ext_dir" install --legacy-peer-deps
	fi
done

info "3/6 Configurando scripts nativos y recompilando addons para Electron..."
if npm install-scripts --help >/dev/null 2>&1; then
	NATIVE_PKGS=(electron node-pty @parcel/watcher @vscode/policy-watcher @vscode/spdlog @vscode/sqlite3 kerberos keytar native-keymap native-watchdog @swc/core esbuild better-sqlite3 @duckdb/node-api)
	for pkg in "${NATIVE_PKGS[@]}"; do
		npm install-scripts approve "$pkg" >/dev/null 2>&1 || true
	done
	ok "Scripts nativos configurados."
else
	warn "Este npm no soporta 'install-scripts approve'; omitiendo."
fi
ELECTRON_VER="$(node -p "require('./package.json').devDependencies.electron")"
for pkg in @vscode/policy-watcher @vscode/spdlog @vscode/sqlite3 node-pty @parcel/watcher keytar kerberos native-keymap native-watchdog; do
	info "  -> Recompilando $pkg para Electron $ELECTRON_VER..."
	npm_config_runtime=electron \
	npm_config_target="$ELECTRON_VER" \
	npm_config_disturl="https://electronjs.org/headers" \
	npm_config_build_from_source=true \
	npm rebuild "$pkg" >/dev/null 2>&1 || warn "  No se pudo recompilar $pkg (verifica headers/compilador C++)."
done

if [ "$SKIP_ELECTRON" = false ]; then
	info "4/6 Descargando/verificando binario de Electron..."
	npm run electron
	ok "Electron listo en .build/electron/."
else
	warn "4/6 Descarga de Electron omitida (--skip-electron)."
fi

if [ "$SKIP_BUILTIN_EXT" = false ]; then
	info "5/6 Descargando extensiones built-in (incl. PostgreSQL oficial v0.6.0)..."
	npm run download-builtin-extensions
else
	warn "5/6 Descarga de extensiones built-in omitida (--skip-builtin-ext)."
fi

if [ "$SKIP_COMPILE" = false ]; then
	info "6/6 Compilando build/, extensiones integradas y cliente completo (out/)..."
	export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=8192}"
	npm --prefix build run compile
	npm --prefix extensions/postgresql run compile
	npm --prefix extensions/mysql run compile
	npm --prefix extensions/duckdb run compile
	npm --prefix extensions/sqlite run compile
	npm --prefix extensions/ai-agents run compile
	npm run compile
	ok "Compilacion completa finalizada con exito."
else
	warn "6/6 Compilacion inicial omitida (--skip-compile)."
fi

cat <<'EOF'

Entorno unificado listo (sin telemetria). Siguientes pasos:
  - Iniciar aplicacion de escritorio: ./scripts/sql.sh
  - Generar binarios de produccion:   ./build.sh --os linux --arch x64
  - Construir imagen Docker web:      ./docker-build.sh
  - Ejecutar auditoria de seguridad:  ./security-check-fix.sh --check --report security-report/report.md
EOF
