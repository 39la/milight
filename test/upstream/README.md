# Misskey upstream e2e (opt-in)

Runs selected files from a local Misskey checkout against this Worker,
without copying the upstream test code.

```sh
MISSKEY_DIR=/path/to/misskey \
  bunx vitest run --config test/upstream/vitest.config.ts api-visibility
```

`MISSKEY_DIR` is required and must point to a checkout matching
`frontend/misskey/lock.json`. The harness does not assume any git-ignored
cache directory.

- `vitest.config.ts` includes `<MISSKEY_DIR>/packages/backend/test/e2e/*.ts`
  and resolves `../utils.js` only for those files.
- `utils.ts` replaces Misskey's backend `utils.ts`: accounts are seeded
  directly (no Fedify key generation), and API calls go through `app.request()`.
- Not part of `bun run test` and not run in CI. The upstream tests are AGPL;
  this directory contains no copied test code.
- Files that import `@/...`, use `initTestDb`, admin endpoints, or uploads
  cannot run through this adapter.

Observed with `api-visibility.ts`: 46 passed / 32 failed (78).
`note-notify.ts`: 2 passed / 6 failed (8). The failures are the compatibility
findings; see `docs/design/testing-by-upstream-e2e.md`.
