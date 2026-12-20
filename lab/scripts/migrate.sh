#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Applies the D1 migrations to the lab's isolated local state
# (lab/.state/cf-state). Safe to rerun.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
root="$(cd "$here/.." && pwd)"
state="$here/.state/cf-state"

cd "$root"
d1_id="$(bun -e 'import { loadDevConfig } from "./config.dev.ts"; console.log(loadDevConfig().worker.d1Id)')"
mkdir -p "$here/.state"
bunx cf d1 migrations apply "$d1_id" --local --persist-to "$state"
