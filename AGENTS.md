# Timescape Site Agent Guidelines

Repository for the player-facing **The Timescape** TTRPG campaign wiki built with Quartz v5 and synced from an external Obsidian vault (`The Timescape`).

## Vault Sync & Spoiler Safety

- **Zero GM leakage**: Never read, copy, log, or include GM-only body prose, hidden/GM map layers (`gm-only`, `visible: false`), or unreferenced private frontmatter fields into `content/`, scripts, commit messages, or tests.
  - Inline Dataview (`=this.*`) and Meta Bind (`INPUT[...]`, `VIEW[{...}]`) resolution in `scripts/vault/markdown.mjs` must read **only** YAML frontmatter from `pfn-source` and never follow cross-file `#` or `memory^` targets.
- **Canonical paths & exclusions**:
  - Published Markdown paths come from `pfn-source` (`resolvePublishedRelPath`) because Obsidian Player Facing Notes leaves old filenames behind in `z_player_facing/` after renames.
  - Keep `z_Templates` excluded in both `DEFAULT_IGNORED_PLAYER_FACING_DIRS` (`scripts/vault/utils.mjs`) and `ignorePatterns` (`quartz.config.yaml`).
- **Modular layout**: Keep `scripts/sync-vault.mjs` as a thin orchestrator + CLI; place cohesive vault logic in `scripts/vault/` (`utils.mjs`, `maps.mjs`, `markdown.mjs`, `assets.mjs`, `pfn.mjs`, `git-timestamps.mjs`) with unit tests alongside each module (`scripts/vault/*.test.mjs`).

## Quartz v5 & Styling Invariants (`quartz/styles/chrysopolis.scss`)

- **CSS load order**: `index-*.css` loads _before_ plugin `component-*.css`. Always use higher selector specificity (e.g., `.page ...`) when overriding plugin component styles, and keep core `quartz/` edits minimal.
- **Tables inside callouts/content**: `base.scss` sets `margin: 1rem; padding: 1.5rem;` on `.table-container > table`. Keep `margin: 0; padding: 0; box-sizing: border-box;` on `& > table` in `chrysopolis.scss` so `width: 100%` tables do not trigger horizontal scrollbars.
- **Mobile stacking contexts**: `base.scss` gives `.sidebar.left` `z-index: 1`. Keep mobile `.sidebar.left` at `z-index: 100` and `.ttrpg-map-root` at `isolation: isolate; z-index: 0;` so map controls (`.zm-hud`) and markers stay beneath the mobile nav bar.
- **Obsidian Infobox callouts**: `[!infobox|no-table-header]` renders `.callout-title` and an empty `<thead>`; keep both hidden inside `[data-callout="infobox"]` / `[data-callout-metadata*="no-table-header"]` so only the `h6` header banner displays.

## Git & User Shell Conventions

- **Never commit or push** without explicit user confirmation, and **never modify git remotes** (`.git/config`).
- **User shell**: When giving commands to the user, format them for **Windows Cmder (`cmd.exe`)**, quoting paths containing spaces (`"..."`) and joining sequential commands explicitly with `&&` on a single line.
