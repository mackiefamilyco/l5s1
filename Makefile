.PHONY: up down rebuild logs test run data-backup db-check data-reset dev help security gosec govulncheck lint-fe vet

help: ## Show targets
	@grep -E '^[a-zA-Z_-]+:.*?##' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  %-16s %s\n", $$1, $$2}'

VERSION := $(shell tr -d '[:space:]' < VERSION 2>/dev/null || echo 0.0.0-dev)

up: ## Build & start Docker stack (passkeys persist in ./data)
	mkdir -p data
	docker compose build --build-arg VERSION=$(VERSION) --build-arg COMMIT=local --build-arg BUILD_TIME=$$(date -u +%Y-%m-%dT%H:%M:%SZ) --build-arg APP_UID=$$(id -u)
	docker compose up -d
	@echo "Open http://localhost:8080  (use localhost, not 127.0.0.1) · v$(VERSION)"

pull-ghcr: ## Run published image (IMAGE_TAG=v0.0.1-beta.36)
	mkdir -p data
	docker compose -f docker-compose.ghcr.yml pull
	docker compose -f docker-compose.ghcr.yml up -d
	@echo "Open http://localhost:8080 · image tag $${IMAGE_TAG:-v0.0.1-beta.36}"

dev: ## Start with host frontend bind-mount for UI iteration
	mkdir -p data
	APP_UID=$$(id -u) docker compose --profile dev up --build -d app-dev
	@echo "Open http://localhost:8080  (frontend live from ./frontend)"

down: ## Stop containers (keeps ./data passkeys)
	docker compose --profile dev down

rebuild: ## Rebuild image without wiping data
	mkdir -p data
	docker compose build --build-arg APP_UID=$$(id -u)
	docker compose up -d

logs: ## Tail app logs
	docker compose logs -f app

test: ## Run Go tests on host
	cd backend && go test ./...

run: ## Run API on host (uses ./data for SQLite — same passkeys as Docker if shared)
	mkdir -p data
	cd backend && DATA_DIR=../data DATABASE_DSN='file:../data/l5s1.db?cache=shared&mode=rwc' \
		FRONTEND_DIR=../frontend WEBAUTHN_RP_ID=localhost \
		WEBAUTHN_ORIGINS=http://localhost:8080 go run ./cmd/server

data-backup: ## Atomic SQLite snapshot (VACUUM INTO, WAL-safe) to data/backups/
	@if [ -f data/l5s1.db ]; then cd backend && go run ./cmd/dbbackup -db ../data/l5s1.db; \
	else echo "No data/l5s1.db yet - nothing to back up."; fi

db-check: ## Read-only foreign_key_check report (DB=path, default data/l5s1.db; use a COPY of live data)
	cd backend && go run ./cmd/dbcheck -db $(or $(abspath $(DB)),$(abspath ../data/l5s1.db))

data-reset: ## DANGER: delete local DB (all passkeys/users/logs)
	@echo "This deletes ./data/l5s1.db and all registered passkeys."
	@read -p "Type YES to confirm: " ans; [ "$$ans" = "YES" ] || exit 1
	rm -f data/l5s1.db data/l5s1.db-*
	@echo "Data wiped. Next start will re-seed config/admin shell."

# —— Security ——

security: vet gosec govulncheck lint-fe ## Full security suite (Go + frontend)
	@echo "All security checks finished."

vet: ## go vet
	cd backend && go vet ./...

gosec: ## gosec static analysis
	cd backend && gosec -fmt text ./...

govulncheck: ## govulncheck dependency CVEs
	cd backend && govulncheck ./...

lint-fe: ## ESLint + security plugin on frontend JS (pinned via package-lock)
	cd frontend && npm ci --silent && npx eslint js/
