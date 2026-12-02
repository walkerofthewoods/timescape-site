---
name: timescape-verify
description: >-
  Use this skill when syncing the external Obsidian vault, building the Quartz site,
  or running unit, static-link, and Playwright E2E checks for timescape-site on Windows.
---

# Timescape Verification Workflow

Run these steps after modifying vault sync scripts, Quartz configuration, stylesheets, or client scripts.

## Steps

1. **Format, Typecheck, and Script Unit Tests**

   ```powershell
   npx prettier --write package.json scripts/*.mjs scripts/vault/*.mjs quartz/styles/chrysopolis.scss tests/e2e/site.spec.mjs
   npm run test:scripts
   npm run check
   ```
   - `npm run test:scripts` executes both `scripts/*.test.mjs` and `scripts/vault/*.test.mjs`.

2. **Sync the External Obsidian Vault (`The Timescape`)**
   Invoke Node directly rather than `npm run sync:vault -- --no-obsidian` (npm 11 intercepts `--no-obsidian` as an unknown CLI config):

   ```powershell
   node scripts/sync-vault.mjs --no-obsidian "C:\Users\walke\OneDrive\Documents\The Timescape"
   ```
   - On Windows, OneDrive vault paths sit outside the default terminal sandbox: attempt sandboxed first, and if access is denied, re-run outside the sandbox keeping the exact same `toolSummary`.
   - If Obsidian Player Facing Notes export drift is reported, ask the user to run _Player Facing Notes: Sync vault_ in Obsidian (or use `npm run dev`) before re-checking.

3. **Build and Verify Static Output**

   ```powershell
   npm run build
   if ($LASTEXITCODE -eq 0) { npm run check:site }
   ```
   - `npm run build` runs Quartz and then `scripts/fix-map-asset-paths.mjs` (needed for `/timescape-site` base paths and resolved map pin `href`s).
   - `npm run check:site` verifies internal links, media refs, map configs, and absence of `gm-only` / hidden map layers.

4. **Run Playwright E2E Smoke Tests**
   ```powershell
   npm run test:e2e
   ```
   - On Windows, if `npm run test:e2e` passes all tests (`ok 1..N`) inside the sandbox and hangs during `webServer` teardown, cancel the background task and re-run outside the sandbox (with identical `toolSummary`) to obtain a clean exit code `0`.

## Shell Notes (Agent PowerShell 5.1)

- Avoid `&&` in agent commands; chain with `; if ($LASTEXITCODE -eq 0) { ... }`.
- When running inline Node verification scripts from PowerShell, pipe via `@' ... '@ | node --input-type=module` instead of `node -e '...'` so quotes are preserved intact.
