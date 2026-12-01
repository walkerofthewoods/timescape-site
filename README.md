# The Timescape Site

Player-facing web journal for **The Timescape** TTRPG campaign, built with [Quartz v5](https://quartz.jzhao.xyz/) and synced from the separate Obsidian vault repository.

## Local Development

Set `TIMESCAPE_VAULT` (or pass the path directly) to sync `z_player_facing/` and referenced `z_Assets/` files into `content/` (which is gitignored):

```bash
export TIMESCAPE_VAULT=/path/to/timescape-vault
npm run sync:vault
# or: npm run sync:vault -- /path/to/timescape-vault
```

Locally, `npm run sync:vault` (and `npm run dev`) automatically refreshes Obsidian Player Facing Notes exports when drift is detected—opening Obsidian if needed—before syncing into `content/`. In CI (`CI=true`), or when passing `-- --no-obsidian`, it skips Obsidian and fails loudly if `z_player_facing/` has drifted. _(If you use multiple Obsidian vaults, set `TIMESCAPE_VAULT_NAME` or pass `-- --vault-name "<VaultName>"`, and make sure Obsidian's CLI is enabled in **Settings -> General -> Command line interface**.)_

Build and preview locally:

```bash
npm run install-plugins
npm run dev            # syncs vault (refreshing Obsidian PFN exports locally if stale) and serves into .quartz-preview/
npm run serve          # runs quartz build --serve into .quartz-preview/ without re-syncing
npm run build          # builds public/ and rewrites map asset paths for GitHub Pages
```

`dev` and `serve` write to `.quartz-preview/` with a dedicated esbuild cache so `npm run build` and `npm run test:e2e` do not disrupt a running dev server. If `z_player_facing/index.md` does not exist in the vault, `scripts/sync-vault.mjs` falls back to `overrides/index.md`.

### Automatic Vault `pre-commit` Hook

To ensure edits made outside Obsidian update `z_player_facing/` automatically before you commit in your Obsidian vault repo (launching Obsidian if needed and staging `z_player_facing/` into the same commit), copy `scripts/vault-pre-commit.sh` into your vault's `.git/hooks/pre-commit`:

```bash
cp scripts/vault-pre-commit.sh /path/to/timescape-vault/.git/hooks/pre-commit && chmod +x /path/to/timescape-vault/.git/hooks/pre-commit
```

On Windows Cmder / Command Prompt:

```cmd
copy scripts\vault-pre-commit.sh C:\path\to\timescape-vault\.git\hooks\pre-commit
```

## Testing & Verification

```bash
npm run test:scripts   # unit tests for vault sync, map path rewriting, and static checks
npm run check:site     # verifies public/ HTML, internal links, media, and map configs
npm run test:e2e       # Playwright smoke tests against the built site in public/
npm run check          # TypeScript check and Prettier formatting check
```

## GitHub Actions Deployment Setup

The [deploy workflow](.github/workflows/deploy.yml) checks out the vault repository directly during CI builds instead of storing synced Markdown or map images in this repository. Configure the following in **Settings -> Secrets and variables -> Actions**:

- **Variable `VAULT_REPO`** (required): `<owner>/<vault-repo>` of the Obsidian vault repository.
- **Secret `VAULT_TOKEN`** (required if the vault repo is private): a fine-grained PAT with read-only `Contents: Read` permission on `VAULT_REPO`.

To automatically redeploy whenever player-facing vault content or map assets are pushed, add a `SITE_DISPATCH_TOKEN` secret to the vault repository (a fine-grained PAT with `Contents: Read and write` permission on `walkerofthewoods/timescape-site`) and create `.github/workflows/trigger-site-deploy.yml` in the vault repository:

```yaml
name: Trigger Timescape site deploy

on:
  push:
    branches: [main]
    paths:
      - "z_player_facing/**"
      - "!z_player_facing/z_Templates/**"
      - "z_Assets/**"
  workflow_dispatch:

jobs:
  trigger:
    runs-on: ubuntu-latest
    steps:
      - name: Dispatch vault-updated event to timescape-site
        env:
          SITE_DISPATCH_TOKEN: ${{ secrets.SITE_DISPATCH_TOKEN }}
        run: |
          if [ -z "$SITE_DISPATCH_TOKEN" ]; then
            echo "::error::Secret SITE_DISPATCH_TOKEN is not set in the vault repository."
            exit 1
          fi
          curl -fsSL -X POST \
            -H "Accept: application/vnd.github+json" \
            -H "X-GitHub-Api-Version: 2022-11-28" \
            -H "Authorization: Bearer $SITE_DISPATCH_TOKEN" \
            https://api.github.com/repos/walkerofthewoods/timescape-site/dispatches \
            -d '{"event_type":"vault-updated"}'
```
