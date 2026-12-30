# Azure Data Studio (Edición Modernizada, Sin Telemetría)

Fork modernizado de Azure Data Studio orientado a productividad multi-motor y privacidad:

- **Stack actualizado**: `Node.js >= 20`, `npm@12.2.3`, `TypeScript 6.0.3`, `Angular 22.3.4`, `RxJS 7.8.2`, `Electron 45.8.3`, `ESLint 10.17.0` (Flat Config).
- **Cero telemetría**: telemetría, experimentación (TAS), claves `aiKey`/`ariaKey`, endpoints salientes y avisos de opt-out eliminados por completo a nivel de plataforma y manifiestos.
- **5 motores de BD incluidos por defecto**: SQL Server, PostgreSQL, MySQL, DuckDB y SQLite.
- **Integración nativa de Agentes de IA**: Claude (Anthropic), Antigravity/Gemini, Codex/OpenAI, Ollama (local) y endpoints OpenAI-compatible.
- **Despliegue web en Docker** protegido por llave de acceso (`ADS_ACCESS_KEY`).

---

## Tabla de contenidos

1. [Motores de BD y Agentes de IA incluidos](#motores-de-bd-y-agentes-de-ia-incluidos)
2. [Prerrequisitos del sistema](#prerrequisitos-del-sistema)
3. [Instalación y preparación del entorno (`start-env.sh`)](#instalación-y-preparación-del-entorno-start-envsh)
4. [Compilación y ejecución en desarrollo](#compilación-y-ejecución-en-desarrollo)
5. [Generación de binarios de producción (`build.sh`)](#generación-de-binarios-de-producción-buildsh)
6. [Despliegue en Docker vía navegador (`docker-build.sh`)](#despliegue-en-docker-vía-navegador-docker-buildsh)
7. [Auditoría y remediación de seguridad (`security-check-fix.sh`)](#auditoría-y-remediación-de-seguridad-security-check-fixsh)
8. [Privacidad y telemetría](#privacidad-y-telemetría)

---

## Motores de BD y Agentes de IA incluidos

### Motores de bases de datos (precargados en el build)
| Motor | Proveedor / Ubicación | Notas |
| :--- | :--- | :--- |
| **SQL Server** | `extensions/mssql` | Incluye por defecto `query-history`, `import`, `schema-compare`, `sql-database-projects` y `dacpac`. |
| **PostgreSQL** | `extensions/postgresql` | Proveedor nativo `azdata` basado en `postgres` (postgres.js) + `sql-formatter`. |
| **MySQL** | `extensions/mysql` | Proveedor nativo `azdata` basado en `mysql2` + `sql-formatter`. |
| **DuckDB** | `extensions/duckdb` | Proveedor nativo `azdata` basado en `@duckdb/node-api` + `sql-formatter` (`.duckdb`, `:memory:`, Parquet/CSV/JSON). |
| **SQLite** | `extensions/sqlite` | Proveedor nativo `azdata` basado en `better-sqlite3` + `sql-formatter` (`.sqlite`, `.sqlite3`, `.db`, `:memory:`). |

### Agentes de IA (`extensions/ai-agents`)
Extensión integrada sin dependencias externas y con cero telemetría:
- **Chat lateral (`AI Agents`)**: selector de proveedor, adjunto de SQL/código seleccionado e inserción directa en el editor.
- **Proveedores soportados**: **Claude** (Anthropic Messages API), **Antigravity / Gemini**, **Codex / OpenAI**, **Ollama (local)** y **Custom OpenAI-compatible**.
- **Almacenamiento seguro**: las API keys se guardan únicamente en `vscode.SecretStorage` local (`AI Agents: Configure Provider API Key`).
- **Lanzadores CLI en terminal integrada**: `claude`, `agy`, `codex` y comando personalizado (`aiAgents.cli.customCommand`).
- **Acciones SQL en menú contextual**: `AI: Explain SQL`, `AI: Optimize SQL`, `AI: Fix SQL` y `AI: Generate SQL`.

---

## Prerrequisitos del sistema

- **Comunes**: `git`, `node >= 20`, `npm >= 12`, `python3`, `make`, compilador C++ (`g++` o `clang++`), `pkg-config`.
- **Linux**:
  - **Arch / CachyOS**:
    ```bash
    sudo pacman -S --needed libx11 libxkbfile libsecret krb5 gtk3 nss mesa alsa-lib
    ```
  - **Debian / Ubuntu**:
    ```bash
    sudo apt-get install -y libx11-dev libxkbfile-dev libsecret-1-dev libkrb5-dev libgtk-3-dev libnss3 libgbm1 libasound2
    ```
  - **Fedora / RHEL**:
    ```bash
    sudo dnf install -y libX11-devel libxkbfile-devel libsecret-devel krb5-devel gtk3-devel nss mesa-libgbm alsa-lib
    ```
- **macOS**: Xcode Command Line Tools (`xcode-select --install`).
- **Windows**: Visual Studio Build Tools (C++ workload) y Python 3.

> Los clientes CLI (`sqlcmd`, `psql`, `mysql`, `duckdb`, `sqlite3`, `claude`, `agy`, `codex`, `ollama`) son opcionales.

---

## Instalación y preparación del entorno (`start-env.sh`)

El script unificado `./start-env.sh` valida prerrequisitos, instala dependencias npm (con `--legacy-peer-deps` y `VSCODE_SKIP_EXTENSIONS_INSTALL=1` para evitar descargas heredadas bloqueadas con `HTTP 403`), aprueba scripts nativos en npm 12+, descarga Electron, sincroniza extensiones built-in y compila el proyecto completo:

```bash
# Bootstrap completo + verificación de CLIs de BD y de IA
./start-env.sh --with-all-clis
```

### Opciones disponibles
| Bandera | Descripción |
| :--- | :--- |
| `--check-only` | Solo valida prerrequisitos sin instalar ni compilar. |
| `--with-db-clis` | Verifica clientes CLI de BD (`sqlcmd`, `psql`, `mysql`, `duckdb`, `sqlite3`). |
| `--with-ai-clis` | Verifica clientes CLI de IA (`claude`, `agy`, `codex`, `ollama`). |
| `--with-all-clis` | Equivale a `--with-db-clis --with-ai-clis`. |
| `--skip-electron` | Omite la descarga de Electron en `.build/electron/`. |
| `--skip-builtin-ext` | Omite la descarga de extensiones built-in (PostgreSQL). |
| `--skip-compile` | Omite la compilación inicial (`build/`, extensiones y `out/`). |
| `-h`, `--help` | Muestra la ayuda. |

> Si solo quieres comprobar tu máquina antes de instalar:
> ```bash
> ./start-env.sh --check-only --with-all-clis
> ```

---

## Compilación y ejecución en desarrollo

### Iniciar la aplicación de escritorio
```bash
./scripts/sql.sh
```
> Todos los scripts principales en `scripts/` ya están migrados de `yarn` a `npm`.

### Comandos útiles de desarrollo y verificación
```bash
# Compilar build/
npm --prefix build run compile

# Compilar extensiones integradas
npm --prefix extensions/postgresql run compile
npm --prefix extensions/mysql run compile
npm --prefix extensions/duckdb run compile
npm --prefix extensions/sqlite run compile
npm --prefix extensions/ai-agents run compile

# Compilación completa (cliente + extensiones + media)
npm run compile

# Compilación rápida de build (src/ -> out-build/)
npm run compile-build

# Modo watch en desarrollo
npm run watch

# Verificaciones de tipos y seguridad estática
npm run monaco-compile-check
npm run vscode-dts-compile-check
npm run tsec-compile-check

# Descargar/verificar Electron y extensiones built-in manualmente
npm run electron
npm run download-builtin-extensions
```

---

## Generación de binarios de producción (`build.sh`)

Genera artefactos listos para producción verificando la inclusión de los 5 motores de BD y `ai-agents`, consolidando la salida en `dist/<version>/<os>-<arch>/` junto con `SHA256SUMS.txt`.

```bash
# Linux x64 (binario + .tar.gz + .deb/.rpm si dpkg-deb/rpmbuild están disponibles)
./build.sh --os linux --arch x64

# macOS arm64 (bundle .app + .zip; .dmg en host macOS)
./build.sh --os macos --arch arm64

# Windows x64 (bundle + .zip; instalador .exe en Windows o con wine/Inno Setup)
./build.sh --os windows --arch x64

# Todos los SOs y arquitecturas
./build.sh --os all --arch all --clean
```

### Opciones de `build.sh`
| Bandera | Valores | Descripción |
| :--- | :--- | :--- |
| `--os` | `linux`, `macos`, `windows`, `all` | Sistema operativo destino (por defecto: host actual). |
| `--arch` | `x64`, `arm64`, `all` | Arquitectura destino (por defecto: `x64`). |
| `--format` | `all`, `archive`, `installer` | Tipo de artefactos a generar (por defecto: `all`). |
| `--skip-compile` | — | Omite la compilación y minificación previa. |
| `--clean` | — | Limpia `dist/` antes de empaquetar. |

> **Nota sobre compilación cruzada**: los módulos nativos C++ (`.node` como `node-pty`, `kerberos`, `keytar`, `better-sqlite3`, `@duckdb/node-api`) requieren compilarse en el SO/arquitectura destino (o en una matriz de CI) para compatibilidad binaria completa.

---

## Despliegue en Docker vía navegador (`docker-build.sh`)

El contenedor multi-stage (`Dockerfile`) ejecuta el servidor web de Azure Data Studio en `127.0.0.1:9888` detrás de un **Auth Gateway Node.js** (`docker/web-server/server.js`) expuesto en el puerto `8080`, con usuario no-root (`adsuser`).

### 1. Construir la imagen
```bash
./docker-build.sh
```
Opciones opcionales:
```bash
./docker-build.sh --tag mi-registro/azuredatastudio-web:1.53.0 --platform linux/amd64 --no-cache --push
```

### 2. Ejecutar el contenedor
La variable de entorno **`ADS_ACCESS_KEY`** es obligatoria y debe tener al menos **12 caracteres** (el contenedor falla al arrancar si no se define).

```bash
docker run -d \
  -p 8080:8080 \
  -e ADS_ACCESS_KEY="<tu-llave-segura-min-12-chars>" \
  -v ads_data:/data \
  -v "$(pwd)":/workspace \
  --name ads-web \
  azuredatastudio-web:latest
```

Abre `http://localhost:8080`, ingresa la llave de acceso configurada y accederás al entorno web.

### Variables de entorno del Auth Gateway
| Variable | Requerida | Default | Descripción |
| :--- | :---: | :--- | :--- |
| `ADS_ACCESS_KEY` | Sí | — | Llave de acceso para iniciar sesión (mínimo 12 caracteres). |
| `ADS_COOKIE_SECURE` | No | `false` | Pon `true` cuando el contenedor corra detrás de HTTPS / reverse proxy TLS. |
| `ADS_LISTEN_PORT` | No | `8080` | Puerto HTTP expuesto por el Auth Gateway. |

### Seguridad del gateway
- Comparación en tiempo constante (`crypto.timingSafeEqual` sobre digest SHA-256).
- Rate limiting por IP (10 intentos fallidos / 15 min → `HTTP 429`).
- Cookie de sesión firmada HMAC-SHA256 (`HttpOnly; SameSite=Strict; Path=/`).
- Endpoints: `GET /login`, `POST /login`, `POST /logout`, `GET /healthz`.
- Proxy HTTP y WebSocket (`Upgrade`) autenticados hacia `127.0.0.1:9888`.

---

## Auditoría y remediación de seguridad (`security-check-fix.sh`)

Valida dependencias npm (`root`, `build`, `extensions`, `extensions/{mysql,duckdb,sqlite}`, `test/{automation,smoke}`), SAST frontend/backend (`tsec`, `rejectUnauthorized: false`, `eval`/`new Function`), secretos (`gitleaks` con `.gitleaks.toml`), `Dockerfile`/Auth Gateway (`hadolint`, `trivy`) y scripts shell (`bash -n`, `shellcheck`).

```bash
# Solo auditoría + reporte en Markdown
./security-check-fix.sh --check --report security-report/report.md

# Aplicar fixes seguros (npm audit fix) y re-verificar compilación
./security-check-fix.sh --fix

# Verificación rápida omitiendo tsec/eslint
./security-check-fix.sh --check --skip-lint
```

> El modo `--fix-force` permite `npm audit fix --force` únicamente bajo confirmación interactiva explícita.

---

## Privacidad y telemetría

Toda la telemetría del proyecto ha sido deshabilitada y eliminada:
- `supportsTelemetry()` siempre retorna `false` y `getTelemetryLevel()` siempre retorna `TelemetryLevel.NONE`.
- `TelemetryService` y `AbstractOneDataSystemAppender` operan como no-op (sin tráfico hacia `mobile.events.data.microsoft.com`).
- Experimentación remota (`BaseAssignmentService` / `tas-client-umd`) deshabilitada.
- Eliminadas las claves `aiKey` y `ariaKey` de `product.json` y de todos los manifiestos `extensions/*/package.json` y `samples/*/package.json`.
- Eliminados los avisos de opt-out y encuestas (`npsSurveyUrl`, `sendASmile`, `telemetryOptOutUrl`).
