# IGAB justfile — run `just` to see available commands

# ─── Setup ────────────────────────────────────────────────────────────────────

# Copy .env.example to .env if it doesn't exist
init:
    @[ -f .env ] || cp .env.example .env
    @echo "✓ .env ready (edit it before starting)"

# ─── Development ──────────────────────────────────────────────────────────────

# Start all services in dev mode (with live reload); tears down first if already running
dev:
    docker compose --profile dev down --remove-orphans
    docker compose --profile dev watch

# Start only the database container
dev-db:
    docker compose up db -d

# Run backend with live reload (reads DB creds from .env, connects to localhost)
dev-backend:
    #!/usr/bin/env bash
    set -a && source .env && set +a
    # bash mangles JSON arrays from .env; unset so pydantic-settings reads .env directly
    unset CORS_ORIGINS
    BACKUPS_DIR="${BACKUP_DIR:-$(pwd)/backups}"
    cd backend && uv sync && PYTHONPATH=src BACKUPS_DIR="$BACKUPS_DIR" DATABASE_URL="postgresql+asyncpg://${DB_USER}:${DB_PASSWORD}@localhost:${DB_PORT:-5432}/${DB_NAME}" \
        uv run uvicorn igab.main:app --host 0.0.0.0 --port 8000 --reload

# Run frontend dev server with HMR
dev-frontend:
    cd frontend && npm run dev

# Phone-width screenshot sweep with geometry checks (needs the dev stack + IGAB_USER/IGAB_PASS)
mobile-sweep *ARGS:
    cd frontend && node scripts/mobile-sweep.mjs {{ARGS}}

# Regenerate the README screenshot tour from the sample budget (needs the dev stack)
screenshots *ARGS:
    #!/usr/bin/env bash
    set -a && source .env && set +a
    unset CORS_ORIGINS
    cd frontend && node scripts/screenshots.mjs {{ARGS}}

# Run Alembic migrations against the local database
dev-migrate:
    #!/usr/bin/env bash
    set -a && source .env && set +a
    unset CORS_ORIGINS
    cd backend && uv sync && PYTHONPATH=src DATABASE_URL="postgresql+asyncpg://${DB_USER}:${DB_PASSWORD}@localhost:${DB_PORT:-5432}/${DB_NAME}" \
        uv run alembic upgrade head

# Start all services in Docker with live reload (original docker compose watch)
dev-docker:
    docker compose --profile dev watch

# Start all services (no watch)
up:
    docker compose --profile dev up

# Stop all services (any profile)
down:
    docker compose --profile dev --profile production down

# Rebuild all images
build:
    docker compose --profile dev build

# Tail logs
logs service="":
    docker compose logs -f {{ service }}

# ─── Database ─────────────────────────────────────────────────────────────────

# Run Alembic migrations
migrate:
    docker compose exec api uv run alembic upgrade head

# Create a new migration
migration name:
    docker compose exec api uv run alembic revision --autogenerate -m "{{ name }}"

# Rollback last migration
rollback:
    docker compose exec api uv run alembic downgrade -1

# Drop and recreate the database (DESTRUCTIVE)
db-reset:
    docker compose exec db psql -U ${DB_USER:-igab} -c "DROP DATABASE IF EXISTS ${DB_NAME:-igab};"
    docker compose exec db psql -U ${DB_USER:-igab} -c "CREATE DATABASE ${DB_NAME:-igab};"
    just migrate

# Open psql shell
db-shell:
    docker compose exec db psql -U ${DB_USER:-igab} -d ${DB_NAME:-igab}

# ─── Backend ──────────────────────────────────────────────────────────────────

# Open a shell in the API container
api-shell:
    docker compose exec api bash

# Run backend tests with coverage report
test-backend:
    docker compose exec api uv run pytest --cov=igab --cov-report=term-missing

# Run only the fast mock-based unit tests
test-backend-unit:
    docker compose exec api uv run pytest tests/unit

# Run only the real-Postgres integration tests
test-backend-integration:
    docker compose exec api uv run pytest tests/integration

# Generate a sample budget for a user (db service must be up)
sample-budget email name="Sample Budget" tier="starter":
    #!/usr/bin/env bash
    set -a && source .env && set +a
    unset CORS_ORIGINS
    cd backend && PYTHONPATH=src DATABASE_URL="postgresql+asyncpg://${DB_USER}:${DB_PASSWORD}@localhost:${DB_PORT:-5432}/${DB_NAME}" \
        uv run python -m igab.sample_budget --email {{email}} --name "{{name}}" --tier {{tier}}

# Run backend tests locally against localhost Postgres (db service must be up)
test-backend-local *ARGS:
    #!/usr/bin/env bash
    set -a && source .env && set +a
    unset CORS_ORIGINS
    cd backend && DATABASE_URL="postgresql+asyncpg://${DB_USER}:${DB_PASSWORD}@localhost:${DB_PORT:-5432}/${DB_NAME}" \
        uv run pytest {{ARGS}}

# ─── Backups ──────────────────────────────────────────────────────────────────

# Dump the database to ./backups/igab-<timestamp>.dump (pg_dump custom format)
backup:
    #!/usr/bin/env bash
    set -euo pipefail
    mkdir -p backups
    file="backups/igab-$(date +%Y%m%d-%H%M%S).dump"
    docker compose exec -T db pg_dump -U "${DB_USER:-igab}" -Fc "${DB_NAME:-igab}" > "$file"
    echo "wrote $file ($(du -h "$file" | cut -f1))"

# Restore a dump created by `just backup` or the db-backup container — DROPS
# AND REPLACES the database. For *.age dumps, set BACKUP_AGE_KEY_FILE to your
# age identity (private key) file.
#
# Same code path as the in-app restore: scripts/db-backup.sh's restore_into_db,
# run inside the db container (which has the matching pg_restore) with the dump
# on stdin. Not a second pg_restore invocation here — the one this recipe used
# to carry was the `--clean`-only form that left newer tables behind.
restore FILE:
    #!/usr/bin/env bash
    set -euo pipefail
    echo "Restoring {{FILE}} — this REPLACES the current database. Ctrl-C to abort."
    sleep 3
    restore() {
        docker compose exec -T -e PGUSER="${DB_USER:-igab}" -e PGDATABASE="${DB_NAME:-igab}" db \
            sh -c "$(cat scripts/db-backup.sh)" db-backup.sh restore-file -
    }
    if [[ "{{FILE}}" == *.age ]]; then
        : "${BACKUP_AGE_KEY_FILE:?dump is age-encrypted — set BACKUP_AGE_KEY_FILE to your age identity file}"
        age -d -i "$BACKUP_AGE_KEY_FILE" "{{FILE}}" | restore
    else
        restore < "{{FILE}}"
    fi
    # A dump older than the running code brings its own older schema and its
    # own `alembic_version` back with it. Restarting the API re-runs
    # `alembic upgrade head` (its CMD) against what was just restored — without
    # this the container keeps serving new code on the dump's schema, and the
    # first request to touch a column added since fails and rolls its work back.
    echo "Restarting the API so migrations run against the restored database..."
    docker compose restart api
    echo "restore complete"

# Run backend linting
lint-backend:
    docker compose exec api uv run ruff check src/ tests/
    docker compose exec api uv run ruff format --check src/ tests/

# Format backend code
format-backend:
    docker compose exec api uv run ruff format src/ tests/

# Run ty type checking
typecheck-backend:
    docker compose exec api uv run ty check src/

# Run all backend quality checks (lint + typecheck)
check-backend:
    just lint-backend
    just typecheck-backend

# Auto-fix ruff issues, format, then type-check with ty (runs locally)
quality:
    cd backend && uv run ruff check --fix src/ tests/
    cd backend && uv run ruff format src/ tests/
    cd backend && uv run ty check src/
    cd frontend && npm run format

# ─── Frontend ─────────────────────────────────────────────────────────────────

# Open a shell in the frontend container
frontend-shell:
    docker compose --profile dev exec frontend sh

# Run frontend type check
typecheck:
    docker compose --profile dev exec frontend npm run typecheck

# Run frontend tests
test-frontend:
    docker compose --profile dev exec frontend npm test

# Run exactly what CI runs, locally, without Docker.
#
# Every other quality recipe here shells into docker compose, which is fine
# until the containers aren't up — at which point it is tempting to improvise
# an equivalent, and the equivalents are not equivalent. `npx tsc --noEmit` in
# particular exits 0 having checked nothing: the root tsconfig is
# `{"files": [], "references": [...]}`, so with no file arguments it compiles an
# empty program. `tsc -b` (what `npm run typecheck` runs) is the real check.
#
# Run this before pushing and there is nothing left for CI to surprise you with.
ci:
    #!/usr/bin/env bash
    set -euo pipefail
    echo "── personal data ──"             && python3 scripts/check-pii.py
    echo "── file-length budget ──"         && python3 scripts/check-size.py
    echo "── website ──"                   && python3 scripts/website.py
    # src/ AND tests/. Leaving tests out is how 110 of them drifted out of
    # format and collected 141 lint errors while CI stayed green.
    echo "── backend: ruff check ──"        && cd backend && uv run ruff check src/ tests/
    echo "── backend: ruff format check ──" && uv run ruff format --check src/ tests/
    echo "── backend: ty ──"                && uv run ty check src/
    # --cov turns the gate on: `fail_under` in pyproject stops the build if
    # coverage drops below the ratchet. Coverage catches code no test REACHES;
    # it cannot catch a case no test STATES — see the note in pyproject.toml.
    echo "── backend: pytest + coverage ──"  && uv run pytest --cov
    cd ../frontend
    # The formatter is a gate, not a suggestion. Without it `npx prettier`
    # resolves its own defaults and rewrites the tree into a style nothing
    # here uses — which happened, to 472 files.
    echo "── frontend: prettier ──"         && npm run format:check
    echo "── frontend: typecheck ──"        && npm run typecheck
    echo "── frontend: eslint ──"           && npm run lint
    echo "── frontend: vitest + coverage ──" && npm run test:coverage
    echo
    echo "All CI checks passed."

# Coverage report for both halves, with the per-file misses listed. The gate
# itself lives in `just ci`; this is the one you run to decide what to test
# next. Thresholds are ratchets — raise them when the real number rises.
coverage:
    #!/usr/bin/env bash
    set -euo pipefail
    echo "── backend ──"
    cd backend && uv run pytest --cov --cov-report=term-missing --cov-report=html
    echo "  html: backend/htmlcov/index.html"
    echo
    echo "── frontend ──"
    cd ../frontend && npx vitest run --coverage --coverage.reporter=text --coverage.reporter=html
    echo "  html: frontend/coverage/index.html"

# Build the project website and serve it at http://localhost:8321
website:
    python3 scripts/website.py
    python3 -m http.server 8321 --bind 127.0.0.1 --directory website/dist

# ─── Production ───────────────────────────────────────────────────────────────

# Start in production mode (includes nginx)
prod:
    docker compose --profile production up -d

# Create a GitHub release (triggers CI to build and publish images)
#   just release v2026.09.8 notes.md
release VERSION NOTES:
    #!/usr/bin/env bash
    set -euo pipefail
    version="{{VERSION}}"
    # Notes are written, never generated. --generate-notes emits a flat list of
    # PR titles, which reads as a list of branches rather than as what changed:
    # a reader cannot tell a new report from a dependency bump, and one feature
    # split across four stacked PRs appears four times. The house style is
    # feature sections, then Fixes, then Smaller things — see v2026.09.3 and
    # v2026.09.4. Three releases in a row were cut flat because the recipe
    # defaulted to generating them, so the recipe now asks.
    if [ ! -f "{{NOTES}}" ]; then
        echo "Error: notes file not found: {{NOTES}}"
        echo "  Write the release notes first, then pass the file:"
        echo "    just release $version notes.md"
        exit 1
    fi
    # Ensure version starts with 'v'
    [[ "$version" == v* ]] || version="v$version"
    # Validate version format (semver or calver)
    # semver: v1.2.3 or v1.2.3-beta.1
    # calver: v2026.08.0 or v2026.08.1
    if ! [[ "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9.]+)?$ ]]; then
        echo "Error: Version must be semver (1.2.3) or calver (2026.08.0)"
        exit 1
    fi
    # Check for uncommitted changes
    if ! git diff --quiet HEAD; then
        echo "Error: Uncommitted changes. Commit or stash first."
        exit 1
    fi
    # Check gh CLI is available
    if ! command -v gh &> /dev/null; then
        echo "Error: gh CLI not found. Install from https://cli.github.com"
        exit 1
    fi
    echo "Releasing $version..."
    # main is ruleset-protected: direct pushes are rejected and everything
    # lands via PR, so there is never anything to push here. Assert we match
    # the remote instead — otherwise this failed mid-release, after the
    # version checks passed but before the tag existed.
    git fetch --quiet origin main
    if [ "$(git rev-parse main)" != "$(git rev-parse origin/main)" ]; then
        echo "Error: local main and origin/main have diverged."
        echo "  Land the work via a PR, then: git pull --ff-only origin main"
        exit 1
    fi
    # Create release (also creates the tag). The title is the version: without
    # --title, gh leaves it empty, as it did for most releases before this line.
    gh release create "$version" --title "$version" --notes-file "{{NOTES}}" --latest
    echo "✓ Released $version"
    echo "  CI will build and publish images to ghcr.io"
    echo "  Release: https://github.com/brentonmallen1/IGAB/releases/tag/$version"

# What YNAB's own export says Ready to Assign should be — run it beside the
# figure YNAB shows, then import and read the parity line in the summary.
#   just ynab-oracle "~/Downloads/YNAB Export.zip" --credit-card Visa --categories
[positional-arguments]
ynab-oracle FILE *ARGS:
    cd backend && PYTHONPATH=src uv run python scripts/ynab_rta_oracle.py "$@"

# Refuse to ship personal data. Runs first in `just ci`; run it before committing.
check-pii:
    python3 scripts/check-pii.py

# File-length budget (both halves). `--update` reprints the debt list.
check-size *ARGS:
    python3 scripts/check-size.py {{ARGS}}

# Install the git pre-commit hook (scripts/pre-commit). Runs only the checks
# that are instant — personal data, file length, ruff — about 1.8s. eslint,
# tsc and the test suites stay in `just ci`, because a 25-second hook is one
# people bypass. Re-run this after the hook script changes.
hooks:
    #!/usr/bin/env bash
    set -euo pipefail
    hook="$(git rev-parse --git-path hooks/pre-commit)"
    ln -sf "$(git rev-parse --show-toplevel)/scripts/pre-commit" "$hook"
    echo "installed $hook -> scripts/pre-commit"
    echo "bypass a single commit with: git commit --no-verify"

# Repair budgets damaged before synced transfer legs were paired: unlinked
# transfer pairs, card charges filed as income, stranded card envelopes.
# Dry run by default — read the list, then re-run with --apply.
#   just repair-transfers                       # what it would change
#   just repair-transfers --clear-categories     # include pairs whose
#                                                # categories must go first
#   just repair-transfers --clear-categories --apply
[positional-arguments]
repair-transfers *ARGS:
    cd backend && PYTHONPATH=src uv run python scripts/repair_card_payment_transfers.py "$@"

# ─── Utility ──────────────────────────────────────────────────────────────────

# Show running containers
ps:
    docker compose ps

# Remove all containers and volumes (DESTRUCTIVE)
clean:
    docker compose --profile dev --profile production down -v --remove-orphans
