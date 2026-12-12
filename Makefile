IMAGE   := packrat
TAG     := local
COMPOSE := docker compose

.PHONY: build build-aot package-aot run stop logs shell test clean

AOT_TARGET ?=

## Build the Docker image
build:
	$(COMPOSE) build

## Build the standalone server and stage the Playwright runtime packages
build-aot:
	mkdir -p dist/node_modules
	bun build --compile --bytecode $(if $(AOT_TARGET),--target=$(AOT_TARGET)) --root=. --define PACKRAT_COMPILED=true \
		--compile-exec-argv=--no-orphans --outfile=dist/packrat src/server.ts src/pdf/extract-worker.ts
	cp -R node_modules/playwright node_modules/playwright-core dist/node_modules/

## Stage a release archive and SHA-256 checksum for baseline Linux x86-64
package-aot: override AOT_TARGET = bun-linux-x64-baseline
package-aot: build-aot
	./scripts/package-aot.sh

## Build without cache (use after Playwright or dep upgrades)
build-clean:
	$(COMPOSE) build --no-cache

## Start the service in the background
run:
	mkdir -p data config
	$(COMPOSE) up -d --remove-orphans

## Stop the service
stop:
	$(COMPOSE) down

## Tail service logs
logs:
	$(COMPOSE) logs -f packrat

## Open a shell inside the running container
shell:
	$(COMPOSE) exec packrat /bin/sh

## Run tests (host, not inside Docker)
test:
	bun test

## Remove image and containers
clean:
	$(COMPOSE) down --rmi local -v --remove-orphans

## One-shot: build then start
up: build run
