#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Resets the lab to a clean slate: stops the compose stack and deletes both
# Misskey's volumes and milight's lab D1 state / tokens. Generated certificates
# are kept so host trust does not have to be redone.
#
# Stop `bun run dev:lab` first: the dev server holds the D1 files open.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
root="$(cd "$here/.." && pwd)"
state="$here/.state"

if lsof -nP -iTCP:8787 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "warning: something is listening on 127.0.0.1:8787 (cf dev?)." >&2
  echo "stop it first; deleting the lab D1 state underneath a running dev server leaves it stale." >&2
fi

docker compose -f "$here/compose.yaml" down -v --remove-orphans

if [[ -d "$state" ]]; then
  find "$state" -mindepth 1 -maxdepth 1 ! -name certs -exec rm -rf {} +
fi

echo "lab reset (certificates kept in $state/certs)."
echo "next: bun run lab:up && bun run lab:migrate && bun run dev:lab  # then bun run lab:bootstrap"
