#!/usr/bin/env bash
set -euo pipefail
image=${1:?Usage: scripts/smoke-docker.sh IMAGE}
port=${PACKRAT_SMOKE_TLS_PORT:-31443}
work=$(mktemp -d)
container=''
cleanup() {
  local status=$?
  if [[ -n "$container" ]]; then
    if (( status != 0 )); then docker logs "$container" >&2 || true; fi
    docker rm -f "$container" > /dev/null || true
  fi
  rm -rf "$work"
  return "$status"
}
trap cleanup EXIT

bun run scripts/smoke-release.ts seed "$work/archive.db"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=127.0.0.1' \
  -addext 'subjectAltName=IP:127.0.0.1' -keyout "$work/key.pem" -out "$work/cert.pem" 2> "$work/openssl.log"
container=$(docker run -d --shm-size=256m --mount "type=bind,source=$work,target=/data" \
  -p 127.0.0.1::3047 -p 127.0.0.1::3048 \
  -e "PUID=$(id -u)" -e "PGID=$(id -g)" -e PACKRAT_DB=/data/archive.db \
  -e PACKRAT_AUTH_PASSWORD=release-smoke -e "PACKRAT_BASE_URL=https://archive.packrat.test:$port" \
  -e PACKRAT_MCP_ENABLED=1 -e PACKRAT_MCP_HOST=0.0.0.0 -e PACKRAT_MCP_PORT=3048 \
  -e "PACKRAT_MCP_BASE_URL=https://mcp.packrat.test:$port" "$image")
archive="http://$(docker port "$container" 3047/tcp)"
mcp="http://$(docker port "$container" 3048/tcp)"
bun run scripts/smoke-release.ts verify "$archive" "$mcp" "$port" "$work/cert.pem" "$work/key.pem" "$work/rendered.pdf"

docker exec --user "$(id -u):$(id -g)" "$container" bun -e '
  import { extractPdf } from "./src/pdf/extract.ts";
  const result = await extractPdf(await Bun.file("/data/rendered.pdf").bytes());
  if (result.status !== "succeeded" || !result.text.includes("Juniper")) throw new Error("PDF extraction failed");
  console.log("PDF worker passed in the Docker image.");
'
