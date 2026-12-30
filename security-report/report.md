# Security Check Report - Azure Data Studio

- Date: 2026-12-30T18:58:50Z
- Mode: `check`

## 1. Dependencias npm
- `.`: critical=0, high=11, moderate=30, low=3
- `build`: critical=0, high=1, moderate=6, low=0
- `extensions`: critical=0, high=0, moderate=0, low=0
- `extensions/mysql`: critical=0, high=0, moderate=0, low=0
- `extensions/duckdb`: critical=0, high=0, moderate=0, low=0
- `extensions/sqlite`: critical=0, high=0, moderate=0, low=0
- `test/automation`: critical=0, high=0, moderate=4, low=0
- `test/smoke`: critical=0, high=0, moderate=3, low=0

## 2. Frontend & Backend SAST
- tsec/eslint: SKIPPED
- rejectUnauthorized:false: PASS
- eval/new Function: PASS

## 3. Secretos y credenciales
- gitleaks: PASS

## 4. Docker y Web Auth Gateway
- Dockerfile non-root USER: PASS
- Dockerfile HEALTHCHECK: PASS
- .dockerignore: PASS
- Web Auth Gateway checks: verified
- trivy: AVAILABLE

## 5. Scripts shell y permisos
- tracked .env files: PASS
