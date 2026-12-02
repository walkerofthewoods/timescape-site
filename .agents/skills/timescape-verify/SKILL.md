---
name: timescape-verify
description: >-
  Use this skill when syncing the external Obsidian vault, building the Quartz site,
  or running unit, static-link, and Playwright E2E checks for timescape-site on Windows.
---

# Timescape Verification Workflow

By default (per `AGENTS.md`), let the user run verification locally in Cmder (`npm run verify:quick` or `npm run verify`) unless they explicitly ask you to run verification yourself.

## Consolidated Commands (Preferred)

1. **Quick Verification (Script Unit Tests + Typecheck + Prettier)**

   ```powershell
   npm run verify:quick
   ```
   - Runs `scripts/*.test.mjs`, `scripts/vault/*.test.mjs`, `tsc --noEmit`, and `prettier --check` in one command.

2. **Sync the External Obsidian Vault (`The Timescape`)** _(only when vault content changed)_
   Invoke Node directly rather than `npm run sync:vault -- --no-obsidian` (npm 11 intercepts `--no-obsidian` as an unknown CLI config):

   ```powershell
   node scripts/sync-vault.mjs --no-obsidian "C:\Users\walke\OneDrive\Documents\The Timescape"
   ```
   - On Windows, OneDrive vault paths sit outside the default terminal sandbox: attempt sandboxed first, and if access is denied, re-run outside the sandbox keeping the exact same `toolSummary`.
   - If Obsidian Player Facing Notes export drift is reported, ask the user to run _Player Facing Notes: Sync vault_ in Obsidian (or use `npm run dev`) before re-checking.

3. **Full Verification (Format + Unit Tests + Check + Build + Static Check + Playwright E2E)**

   ```powershell
   npm run verify
   ```
   - `npm run build` runs Quartz and then `scripts/fix-map-asset-paths.mjs` (needed for `/timescape-site` base paths and resolved map pin `href`s).
   - `npm run check:site` verifies internal links, media refs, map configs, and absence of `gm-only` / hidden map layers (capped to 25 errors by default; pass `-- --all` to see all).
   - On Windows, if `npm run test:e2e` passes all tests (`ok 1..N`) inside the sandbox and hangs during `webServer` teardown, cancel the background task and re-run `npm run test:e2e` outside the sandbox (with identical `toolSummary`) to obtain a clean exit code `0`.

## Shell Notes (Agent PowerShell 5.1)

- Avoid `&&` in agent commands; chain with `; if ($LASTEXITCODE -eq 0) { ... }`.
- When running inline Node verification scripts from PowerShell, pipe via `@' ... '@ | node --input-type=module` instead of `node -e '...'` so quotes are preserved intact.
