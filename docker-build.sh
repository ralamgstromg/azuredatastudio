#!/usr/bin/env bash
#---------------------------------------------------------------------------------------------
#  Copyright (c) Microsoft Corporation. All rights reserved.
#  Licensed under the MIT License. See License.txt in the project root for license information.
#---------------------------------------------------------------------------------------------
# Builds the Azure Data Studio Web container image with Auth Gateway requiring ADS_ACCESS_KEY.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

VERSION="$(node -p "require('./package.json').version")"
IMAGE_NAME="azuredatastudio-web"
TAG="latest"
PLATFORM=""
NO_CACHE=false
PUSH=false

usage() {
	cat <<'EOF'
Uso: ./docker-build.sh [opciones]

Opciones:
  --tag <nombre:tag>       Nombre/tag personalizado (por defecto: azuredatastudio-web:latest).
  --platform <plataforma>  Plataforma Docker destino (ej. linux/amd64, linux/arm64).
  --no-cache               Reconstruye la imagen sin usar cache.
  --push                   Publica la imagen al registro tras compilar.
  -h, --help               Muestra esta ayuda.
EOF
}

while [ $# -gt 0 ]; do
	case "$1" in
		--tag)
			FULL_TAG="${2:-}"
			if [[ "$FULL_TAG" == *:* ]]; then
				IMAGE_NAME="${FULL_TAG%:*}"
				TAG="${FULL_TAG##*:}"
			else
				IMAGE_NAME="$FULL_TAG"
			fi
			shift 2
			;;
		--platform) PLATFORM="${2:-}"; shift 2 ;;
		--no-cache) NO_CACHE=true; shift ;;
		--push) PUSH=true; shift ;;
		-h|--help) usage; exit 0 ;;
		*) echo "Error: opcion desconocida '$1'" >&2; usage; exit 1 ;;
	esac
done

if ! command -v docker >/dev/null 2>&1; then
	echo "Error: Docker no esta instalado o no se encuentra en PATH." >&2
	exit 1
fi

if ! docker info >/dev/null 2>&1; then
	echo "Error: El daemon de Docker no esta en ejecucion." >&2
	exit 1
fi

BUILD_ARGS=(-t "${IMAGE_NAME}:${TAG}" -t "${IMAGE_NAME}:${VERSION}")
if [ -n "$PLATFORM" ]; then
	BUILD_ARGS+=(--platform "$PLATFORM")
fi
if [ "$NO_CACHE" = true ]; then
	BUILD_ARGS+=(--no-cache)
fi

export DOCKER_BUILDKIT=1
echo "[INFO] Construyendo imagen ${IMAGE_NAME}:${TAG} (version ${VERSION})..."
docker build "${BUILD_ARGS[@]}" -f Dockerfile .

if [ "$PUSH" = true ]; then
	echo "[INFO] Publicando ${IMAGE_NAME}:${TAG} y ${IMAGE_NAME}:${VERSION}..."
	docker push "${IMAGE_NAME}:${TAG}"
	docker push "${IMAGE_NAME}:${VERSION}"
fi

cat <<EOF

[OK] Imagen construida exitosamente: ${IMAGE_NAME}:${TAG}

Ejecutar en navegador (requiere ADS_ACCESS_KEY >= 12 caracteres):
  docker run -d -p 8080:8080 \\
    -e ADS_ACCESS_KEY="<tu-llave-segura-min-12-chars>" \\
    -v ads_data:/data \\
    -v "\$(pwd)":/workspace \\
    --name ads-web \\
    ${IMAGE_NAME}:${TAG}

Abrir en: http://localhost:8080
EOF
