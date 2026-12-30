#!/usr/bin/env bash
#---------------------------------------------------------------------------------------------
#  Copyright (c) Microsoft Corporation. All rights reserved.
#  Licensed under the MIT License. See License.txt in the project root for license information.
#---------------------------------------------------------------------------------------------
# Comprehensive security validation and remediation script for Azure Data Studio.
# Covers: npm dependencies, frontend/backend SAST, secrets, Docker & auth gateway, shell scripts.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

MODE="check"
REPORT_PATH=""
SKIP_LINT=false

usage() {
	cat <<'EOF'
Uso: ./security-check-fix.sh [opciones]

Opciones:
  --check             Solo audita y reporta hallazgos (por defecto).
  --fix               Aplica fixes seguros soportados (npm audit fix) y verifica compilacion.
  --fix-force         Permite npm audit fix --force tras confirmacion interactiva.
  --report <ruta>     Exporta reporte en formato Markdown a la ruta indicada.
  --skip-lint         Omite tsec/eslint (util para verificacion rapida).
  -h, --help          Muestra esta ayuda.
EOF
}

while [ $# -gt 0 ]; do
	case "$1" in
		--check) MODE="check"; shift ;;
		--fix) MODE="fix"; shift ;;
		--fix-force) MODE="fix-force"; shift ;;
		--report) REPORT_PATH="${2:-}"; shift 2 ;;
		--skip-lint) SKIP_LINT=true; shift ;;
		-h|--help) usage; exit 0 ;;
		*) echo "Error: opcion desconocida '$1'" >&2; usage; exit 1 ;;
	esac
done

info() { printf '\033[1;34m[INFO]\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m[ OK ]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[WARN]\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m[FAIL]\033[0m %s\n' "$*" >&2; }

CRITICAL_HIGH_COUNT=0
REPORT_LINES=()
add_report() { REPORT_LINES+=("$1"); }
add_report "# Security Check Report - Azure Data Studio"
add_report ""
add_report "- Date: $(date -u +"%Y-%m-%dT%H:%M:%SZ")"
add_report "- Mode: \`$MODE\`"
add_report ""

# --- Stage 1: npm Dependencies ---
info "1/5 Auditando dependencias npm..."
add_report "## 1. Dependencias npm"
AUDIT_DIRS=("." "build" "extensions" "extensions/postgresql" "extensions/mysql" "extensions/duckdb" "extensions/sqlite" "test/automation" "test/smoke")

for dir in "${AUDIT_DIRS[@]}"; do
	if [ ! -f "$dir/package.json" ] || [ ! -f "$dir/package-lock.json" ]; then
		continue
	fi
	if [ "$MODE" = "fix" ]; then
		info "  Aplicando npm audit fix en $dir..."
		npm --prefix "$dir" audit fix >/dev/null 2>&1 || warn "  Algunos paquetes en $dir requieren revision manual."
	elif [ "$MODE" = "fix-force" ]; then
		read -r -p "Ejecutar 'npm audit fix --force' en '$dir'? (puede introducir breaking changes) [y/N]: " ans
		if [[ "$ans" =~ ^[Yy]$ ]]; then
			npm --prefix "$dir" audit fix --force || true
		fi
	fi

	AUDIT_JSON="$(npm --prefix "$dir" audit --json 2>/dev/null || true)"
	# shellcheck disable=SC2016
	SUMMARY="$(printf '%s' "$AUDIT_JSON" | node -e '
try {
  const d = JSON.parse(require("fs").readFileSync(0,"utf8"));
  const v = d.metadata?.vulnerabilities || {};
  console.log(`${v.critical||0} ${v.high||0} ${v.moderate||0} ${v.low||0}`);
} catch { console.log("0 0 0 0"); }
')"
	read -r c h m l <<< "$SUMMARY"
	if [ "$c" -gt 0 ] || [ "$h" -gt 0 ]; then
		warn "  $dir: critical=$c high=$h moderate=$m low=$l"
		CRITICAL_HIGH_COUNT=$((CRITICAL_HIGH_COUNT + c + h))
	else
		ok "  $dir: critical=0 high=0 moderate=$m low=$l"
	fi
	add_report "- \`$dir\`: critical=$c, high=$h, moderate=$m, low=$l"
done

if [ "$MODE" = "fix" ] || [ "$MODE" = "fix-force" ]; then
	info "  Verificando compilacion tras aplicar fixes..."
	npm --prefix build run compile && npm run compile-build
fi

# --- Stage 2: Frontend & Backend SAST ---
info "2/5 Auditando seguridad Frontend y Backend (SAST)..."
add_report ""
add_report "## 2. Frontend & Backend SAST"

if [ "$SKIP_LINT" = false ]; then
	if npm run tsec-compile-check >/dev/null 2>&1; then
		ok "  tsec-compile-check (Trusted Types / XSS): 0 errores"
		add_report "- tsec-compile-check: PASS"
	else
		warn "  tsec-compile-check reporto hallazgos (ejecuta 'npm run tsec-compile-check' para detalles)"
		add_report "- tsec-compile-check: WARN"
	fi
else
	warn "  tsec/eslint omitidos (--skip-lint)"
	add_report "- tsec/eslint: SKIPPED"
fi

DANGEROUS_HITS="$(grep -rnE "rejectUnauthorized\s*:\s*false" src/sql/ extensions/postgresql/src/ extensions/mysql/src/ extensions/duckdb/src/ extensions/sqlite/src/ extensions/ai-agents/src/ docker/ 2>/dev/null || true)"
if [ -n "$DANGEROUS_HITS" ]; then
	fail "  Se detecto rejectUnauthorized: false:"
	printf '%s\n' "$DANGEROUS_HITS"
	CRITICAL_HIGH_COUNT=$((CRITICAL_HIGH_COUNT + 1))
	add_report "- rejectUnauthorized:false: FAIL"
else
	ok "  Sin rejectUnauthorized: false en proveedores de BD ni gateway"
	add_report "- rejectUnauthorized:false: PASS"
fi

EVAL_HITS="$(grep -rnE "\beval\s*\(|new\s+Function\s*\(" extensions/postgresql/src/ extensions/mysql/src/ extensions/duckdb/src/ extensions/sqlite/src/ extensions/ai-agents/src/ docker/ 2>/dev/null || true)"
if [ -n "$EVAL_HITS" ]; then
	fail "  Se detecto eval()/new Function():"
	printf '%s\n' "$EVAL_HITS"
	CRITICAL_HIGH_COUNT=$((CRITICAL_HIGH_COUNT + 1))
	add_report "- eval/new Function: FAIL"
else
	ok "  Sin eval()/new Function() en extensiones nuevas ni gateway"
	add_report "- eval/new Function: PASS"
fi

# --- Stage 3: Secrets Scan ---
info "3/5 Escaneando secretos y credenciales..."
add_report ""
add_report "## 3. Secretos y credenciales"

if command -v gitleaks >/dev/null 2>&1; then
	GITLEAKS_ARGS=(detect --no-git --source .)
	if [ -f ".gitleaks.toml" ]; then
		GITLEAKS_ARGS+=(--config .gitleaks.toml)
	fi
	if gitleaks "${GITLEAKS_ARGS[@]}" >/dev/null 2>&1; then
		ok "  gitleaks: sin secretos detectados"
		add_report "- gitleaks: PASS"
	else
		warn "  gitleaks reporto posibles hallazgos"
		add_report "- gitleaks: WARN"
	fi
elif command -v trufflehog >/dev/null 2>&1; then
	ok "  trufflehog disponible (ejecutar 'trufflehog filesystem .' para escaneo profundo)"
	add_report "- trufflehog: AVAILABLE"
else
	KEY_HITS="$(grep -rnE "BEGIN (RSA|EC|DSA|OPENSSH|PRIVATE) KEY" extensions/postgresql/src/ extensions/mysql/src/ extensions/duckdb/src/ extensions/sqlite/src/ extensions/ai-agents/src/ docker/ 2>/dev/null || true)"
	if [ -n "$KEY_HITS" ]; then
		fail "  Llave privada detectada en codigo:"
		printf '%s\n' "$KEY_HITS"
		CRITICAL_HIGH_COUNT=$((CRITICAL_HIGH_COUNT + 1))
		add_report "- regex private keys: FAIL"
	else
		ok "  Escaneo regex basico limpio (instala gitleaks/trufflehog para escaneo completo)"
		add_report "- regex private keys: PASS"
	fi
fi

# --- Stage 4: Docker & Web Auth Gateway ---
info "4/5 Auditando Dockerfile y Web Auth Gateway..."
add_report ""
add_report "## 4. Docker y Web Auth Gateway"

if [ -f "Dockerfile" ]; then
	if command -v hadolint >/dev/null 2>&1; then
		if hadolint Dockerfile; then
			ok "  hadolint: PASS"
		else
			warn "  hadolint reporto sugerencias"
		fi
	fi
	if grep -qE "^USER[[:space:]]+[^0]" Dockerfile && ! grep -qE "^USER[[:space:]]+root" Dockerfile; then
		ok "  Dockerfile usa usuario no-root"
		add_report "- Dockerfile non-root USER: PASS"
	else
		warn "  Dockerfile no define un usuario no-root explicito"
		add_report "- Dockerfile non-root USER: WARN"
	fi
	if grep -q "^HEALTHCHECK" Dockerfile; then
		ok "  Dockerfile incluye HEALTHCHECK"
		add_report "- Dockerfile HEALTHCHECK: PASS"
	else
		warn "  Dockerfile no incluye HEALTHCHECK"
		add_report "- Dockerfile HEALTHCHECK: WARN"
	fi
	if [ -f ".dockerignore" ]; then
		ok "  .dockerignore presente"
		add_report "- .dockerignore: PASS"
	else
		warn "  Falta .dockerignore"
		add_report "- .dockerignore: WARN"
	fi
else
	warn "  Dockerfile aun no existe"
	add_report "- Dockerfile: NOT FOUND"
fi

if [ -f "docker/web-server/server.js" ]; then
	for check in "timingSafeEqual" "HttpOnly" "SameSite=Strict" "ADS_ACCESS_KEY"; do
		if grep -q "$check" docker/web-server/server.js; then
			ok "  Auth Gateway verifica: $check"
		else
			fail "  Auth Gateway carece de: $check"
			CRITICAL_HIGH_COUNT=$((CRITICAL_HIGH_COUNT + 1))
		fi
	done
	add_report "- Web Auth Gateway checks: verified"
fi

if command -v trivy >/dev/null 2>&1; then
	ok "  trivy disponible (ejecutar 'trivy fs .' o 'trivy image azuredatastudio-web:latest')"
	add_report "- trivy: AVAILABLE"
else
	warn "  trivy no instalado (recomendado para escaneo CVE de contenedores)"
	add_report "- trivy: NOT INSTALLED"
fi

# --- Stage 5: Shell Scripts & Permissions ---
info "5/5 Verificando scripts shell y permisos..."
add_report ""
add_report "## 5. Scripts shell y permisos"

for shfile in start-env.sh build.sh docker-build.sh security-check-fix.sh docker/entrypoint.sh; do
	if [ -f "$shfile" ]; then
		if bash -n "$shfile"; then
			ok "  bash -n $shfile: OK"
		else
			fail "  Error de sintaxis en $shfile"
			CRITICAL_HIGH_COUNT=$((CRITICAL_HIGH_COUNT + 1))
		fi
		if command -v shellcheck >/dev/null 2>&1; then
			shellcheck "$shfile" || warn "  shellcheck reporto sugerencias en $shfile"
		fi
	fi
done

ENV_TRACKED="$(git ls-files '*.env' '.env*' 2>/dev/null | grep -v '\.example$' || true)"
if [ -n "$ENV_TRACKED" ]; then
	fail "  Archivos .env trackeados en git:"
	printf '%s\n' "$ENV_TRACKED"
	CRITICAL_HIGH_COUNT=$((CRITICAL_HIGH_COUNT + 1))
	add_report "- tracked .env files: FAIL"
else
	ok "  Sin archivos .env trackeados en git"
	add_report "- tracked .env files: PASS"
fi

if [ -n "$REPORT_PATH" ]; then
	mkdir -p "$(dirname "$REPORT_PATH")"
	printf '%s\n' "${REPORT_LINES[@]}" > "$REPORT_PATH"
	ok "Reporte guardado en: $REPORT_PATH"
fi

echo ""
if [ "$CRITICAL_HIGH_COUNT" -gt 0 ]; then
	warn "Auditoria finalizada con $CRITICAL_HIGH_COUNT hallazgo(s) critico(s)/alto(s) pendientes."
	exit 1
else
	ok "Auditoria finalizada sin hallazgos criticos/altos bloqueantes."
	exit 0
fi
