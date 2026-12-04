import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import test from "node:test"
import { parseSyncCliArgs, syncVault } from "./sync-vault.mjs"

function writeFixtureFile(root, relPath, content = "") {
  const fullPath = join(root, ...relPath.split("/"))
  mkdirSync(dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content, "utf8")
  return fullPath
}

function createFixtureWorkspace() {
  const root = mkdtempSync(join(tmpdir(), "timescape-sync-test-"))
  const vault = join(root, "vault")
  const content = join(root, "content")
  const fallbackIndex = join(root, "overrides", "index.md")
  mkdirSync(join(vault, "z_player_facing"), { recursive: true })
  mkdirSync(join(vault, "z_Assets"), { recursive: true })
  writeFixtureFile(root, "overrides/index.md", "---\ntitle: The Timescape\npublish: true\n---\n")
  return { root, vault, content, fallbackIndex }
}

test("syncVault copies player-facing pages, referenced assets, and marker sidecar dependencies", () => {
  const { root, vault, content, fallbackIndex } = createFixtureWorkspace()
  try {
    writeFixtureFile(
      vault,
      "z_player_facing/Atlas/Vasloria.md",
      [
        "---",
        "publish: true",
        "---",
        "![[world-banner.png|500]]",
        "```zoommap",
        "imageBases:",
        "  - path: z_Assets/Vasloria_Map.jpg",
        "```",
      ].join("\n"),
    )
    writeFixtureFile(vault, "z_Assets/Vasloria_Map.jpg", "jpg-bytes")
    writeFixtureFile(
      vault,
      "z_Assets/Vasloria_Map.jpg.markers.json",
      JSON.stringify({
        overlays: [{ path: "z_Assets/RoadsOverlay.png" }],
        markers: [{ stickerPath: "z_Assets/CapitalPin.svg" }],
      }),
    )
    writeFixtureFile(vault, "z_Assets/RoadsOverlay.png", "overlay-bytes")
    writeFixtureFile(vault, "z_Assets/CapitalPin.svg", "svg-bytes")
    writeFixtureFile(vault, "z_Assets/world-banner.png", "banner-bytes")
    writeFixtureFile(vault, "z_Assets/unused.png", "unused-bytes")

    const result = syncVault({
      vaultDirectory: vault,
      contentDirectory: content,
      fallbackIndexPath: fallbackIndex,
    })

    assert.equal(result.copiedPages, 2)
    assert.equal(result.copiedAssets, 5)
    assert.deepEqual(result.missingReferences, [])
    assert.deepEqual(result.disallowedReferences, [])
    assert.ok(existsSync(join(content, "index.md")))
    assert.ok(existsSync(join(content, "Atlas/Vasloria.md")))
    assert.ok(existsSync(join(content, "z_Assets/Vasloria_Map.jpg")))
    assert.ok(existsSync(join(content, "z_Assets/Vasloria_Map.jpg.markers.json")))
    assert.ok(existsSync(join(content, "z_Assets/RoadsOverlay.png")))
    assert.ok(existsSync(join(content, "z_Assets/CapitalPin.svg")))
    assert.ok(existsSync(join(content, "z_Assets/world-banner.png")))
    assert.ok(!existsSync(join(content, "z_Assets/unused.png")))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("syncVault blocks GM markdown spoilers, outside asset folders, path traversal, and .obsidian files", () => {
  const { root, vault, content, fallbackIndex } = createFixtureWorkspace()
  try {
    writeFixtureFile(vault, "GM_Notes/Secret Plot.md", "# BBEG Secret")
    writeFixtureFile(vault, "GM_Notes/dungeon.png", "secret-map")
    writeFixtureFile(vault, ".obsidian/app.json", "{}")
    writeFixtureFile(
      vault,
      "z_player_facing/Session 1.md",
      [
        "---",
        "publish: true",
        "---",
        "![[Secret Plot.md]]",
        "![[Secret Plot]]",
        "[[Session 1.5.md]]",
        "![[GM_Notes/dungeon.png]]",
        "![Secret](../GM_Notes/dungeon.png)",
        "![Config](.obsidian/app.json)",
      ].join("\n"),
    )

    const result = syncVault({
      vaultDirectory: vault,
      contentDirectory: content,
      fallbackIndexPath: fallbackIndex,
    })

    assert.ok(!existsSync(join(content, "GM_Notes")))
    assert.ok(!existsSync(join(content, ".obsidian")))
    assert.deepEqual(result.missingReferences, [])
    assert.deepEqual(result.disallowedReferences, [
      "../GM_Notes/dungeon.png",
      ".obsidian/app.json",
      "GM_Notes/dungeon.png",
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("syncVault preserves vault index.md when present and cleans stale synced files", () => {
  const { root, vault, content, fallbackIndex } = createFixtureWorkspace()
  try {
    writeFixtureFile(content, "StaleNote.md", "old content")
    writeFixtureFile(
      vault,
      "z_player_facing/index.md",
      "---\ntitle: Vault Home\npublish: true\n---\n",
    )
    writeFixtureFile(vault, "z_player_facing/LiveNote.md", "live content")

    const result = syncVault({
      vaultDirectory: vault,
      contentDirectory: content,
      fallbackIndexPath: fallbackIndex,
    })

    assert.equal(result.copiedPages, 2)
    assert.ok(!existsSync(join(content, "StaleNote.md")))
    assert.match(readFileSync(join(content, "index.md"), "utf8"), /Vault Home/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("syncVault reconciles files in place without rewriting unchanged files or deleting content root", () => {
  const { root, vault, content, fallbackIndex } = createFixtureWorkspace()
  try {
    writeFixtureFile(vault, "z_player_facing/Unchanged.md", "same")
    writeFixtureFile(vault, "z_player_facing/Modified.md", "v1")
    writeFixtureFile(vault, "z_player_facing/OldDir/Removed.md", "gone")

    syncVault({
      vaultDirectory: vault,
      contentDirectory: content,
      fallbackIndexPath: fallbackIndex,
    })

    const past = new Date(Date.now() - 60_000)
    const unchangedDest = join(content, "Unchanged.md")
    const modifiedDest = join(content, "Modified.md")
    utimesSync(unchangedDest, past, past)
    utimesSync(modifiedDest, past, past)
    const unchangedMtimeBefore = statSync(unchangedDest).mtimeMs
    const modifiedMtimeBefore = statSync(modifiedDest).mtimeMs

    writeFixtureFile(vault, "z_player_facing/Modified.md", "v2")
    rmSync(join(vault, "z_player_facing/OldDir/Removed.md"))

    const result = syncVault({
      vaultDirectory: vault,
      contentDirectory: content,
      fallbackIndexPath: fallbackIndex,
    })

    assert.equal(result.copiedPages, 3)
    assert.equal(statSync(unchangedDest).mtimeMs, unchangedMtimeBefore)
    assert.notEqual(statSync(modifiedDest).mtimeMs, modifiedMtimeBefore)
    assert.equal(readFileSync(modifiedDest, "utf8"), "v2")
    assert.ok(!existsSync(join(content, "OldDir")))
    assert.ok(existsSync(content))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("syncVault passes with zero drift when exports match despite GM-only edits and unwrapped wikilinks", () => {
  const { root, vault, content, fallbackIndex } = createFixtureWorkspace()
  try {
    writeFixtureFile(
      vault,
      "Campaigns/Prologue.md",
      [
        "---",
        "gm_notes: ambush planned",
        "---",
        "GM secret prep section updated later.",
        "",
        "::pf",
        "**[[House Vorona]]** guards [[Secret GM Note|the Baron]] cleanly.",
        "::/pf",
      ].join("\n"),
    )
    writeFixtureFile(
      vault,
      "z_player_facing/Campaigns/Prologue.md",
      [
        "---",
        "publish: true",
        'pfn-source: "Campaigns/Prologue.md"',
        "tags: [lore]",
        "aliases: [Intro]",
        "---",
        "",
        "**House Vorona** guards the Baron cleanly.",
      ].join("\n"),
    )

    writeFixtureFile(
      vault,
      "Atlas/Vasloria.md",
      [
        "---",
        "pfn: true",
        "---",
        "```zoommap",
        "imageBases:",
        "  - path: z_Assets/Vasloria_Map.jpg",
        "```",
      ].join("\n"),
    )
    writeFixtureFile(
      vault,
      "z_player_facing/Atlas/Vasloria.md",
      [
        "---",
        "publish: true",
        'pfn-source: "Atlas/Vasloria.md"',
        "---",
        "```zoommap",
        "imageBases:",
        "  - path: z_Assets/Vasloria_Map.jpg",
        "```",
      ].join("\n"),
    )
    writeFixtureFile(vault, "z_Assets/Vasloria_Map.jpg", "jpg-bytes")

    const initialResult = syncVault({
      vaultDirectory: vault,
      contentDirectory: content,
      fallbackIndexPath: fallbackIndex,
    })
    assert.deepEqual(initialResult.playerFacingDrift, [])

    // Edit strictly GM-only content outside ::pf in Campaigns/Prologue.md
    writeFixtureFile(
      vault,
      "Campaigns/Prologue.md",
      [
        "---",
        "gm_notes: revised secret trap",
        "---",
        "Completely rewritten GM secret prep.",
        "",
        "::pf",
        "**[[House Vorona]]** guards [[Secret GM Note|the Baron]] cleanly.",
        "::/pf",
      ].join("\n"),
    )

    const afterGmEdit = syncVault({
      vaultDirectory: vault,
      contentDirectory: content,
      fallbackIndexPath: fallbackIndex,
    })
    assert.deepEqual(afterGmEdit.playerFacingDrift, [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("syncVault detects stale, unexported, orphaned, and emptied player-facing exports without leaking secrets", () => {
  const { root, vault, content, fallbackIndex } = createFixtureWorkspace()
  try {
    // 1. Edited ::pf block (out of date)
    writeFixtureFile(
      vault,
      "Campaigns/Prologue.md",
      [
        "PRIVATE SECRET PHRASE DO NOT LEAK",
        "::pf",
        "Updated public recap text NEW_PUBLIC_LINE.",
        "::/pf",
      ].join("\n"),
    )
    writeFixtureFile(
      vault,
      "z_player_facing/Campaigns/Prologue.md",
      [
        "---",
        "publish: true",
        'pfn-source: "Campaigns/Prologue.md"',
        "---",
        "Old exported recap text.",
      ].join("\n"),
    )

    // 2. Unexported source note with player-facing content
    writeFixtureFile(
      vault,
      "Campaigns/NewHandout.md",
      ["---", "pfn: true", "---", "UNEXPORTED_HANDOUT_BODY_TOKEN"].join("\n"),
    )

    // 3. Exported file whose pfn-source was deleted
    writeFixtureFile(
      vault,
      "z_player_facing/Campaigns/DeletedSource.md",
      [
        "---",
        "publish: true",
        'pfn-source: "Campaigns/DeletedSource.md"',
        "---",
        "Orphaned exported copy.",
      ].join("\n"),
    )

    // 4. Exported file whose source no longer has player-facing content
    writeFixtureFile(
      vault,
      "Campaigns/Retracted.md",
      ["---", "pfn: false", "---", "SECRET_RETRACTED_BODY_TOKEN"].join("\n"),
    )
    writeFixtureFile(
      vault,
      "z_player_facing/Campaigns/Retracted.md",
      [
        "---",
        "publish: true",
        'pfn-source: "Campaigns/Retracted.md"',
        "---",
        "Previously published text.",
      ].join("\n"),
    )

    const result = syncVault({
      vaultDirectory: vault,
      contentDirectory: content,
      fallbackIndexPath: fallbackIndex,
    })

    assert.equal(result.playerFacingDrift.length, 4)
    assert.ok(
      result.playerFacingDrift.some((issue) =>
        issue.includes(
          'z_player_facing/Campaigns/Prologue.md: out of date with "Campaigns/Prologue.md"',
        ),
      ),
    )
    assert.ok(
      result.playerFacingDrift.some((issue) =>
        issue.includes(
          "Campaigns/NewHandout.md: has player-facing content not exported to z_player_facing/",
        ),
      ),
    )
    assert.ok(
      result.playerFacingDrift.some((issue) =>
        issue.includes(
          'z_player_facing/Campaigns/DeletedSource.md: references missing pfn-source "Campaigns/DeletedSource.md"',
        ),
      ),
    )
    assert.ok(
      result.playerFacingDrift.some((issue) =>
        issue.includes(
          'z_player_facing/Campaigns/Retracted.md: stale export because "Campaigns/Retracted.md" no longer has player-facing content',
        ),
      ),
    )

    const combinedOutput = result.playerFacingDrift.join("\n")
    assert.doesNotMatch(combinedOutput, /PRIVATE SECRET PHRASE DO NOT LEAK/)
    assert.doesNotMatch(combinedOutput, /NEW_PUBLIC_LINE/)
    assert.doesNotMatch(combinedOutput, /UNEXPORTED_HANDOUT_BODY_TOKEN/)
    assert.doesNotMatch(combinedOutput, /SECRET_RETRACTED_BODY_TOKEN/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("syncVault rewrites z_player_facing link prefixes into content/ without triggering drift or mtime churn", () => {
  const { root, vault, content, fallbackIndex } = createFixtureWorkspace()
  try {
    writeFixtureFile(
      vault,
      "Locations/Capital/Capital.md",
      [
        "::pf",
        "# Capital",
        "Visit [[Locations/Capital/The Cauldron|The Cauldron]].",
        "![[Locations/Capital/emblem.png]]",
        "::/pf",
      ].join("\n"),
    )
    writeFixtureFile(
      vault,
      "Locations/Capital/The Cauldron.md",
      ["::pf", "# The Cauldron", "Inside [[Locations/Capital/Capital|Capital]].", "::/pf"].join(
        "\n",
      ),
    )
    writeFixtureFile(
      vault,
      "z_player_facing/Locations/Capital/Capital.md",
      [
        "---",
        "publish: true",
        'pfn-source: "Locations/Capital/Capital.md"',
        "---",
        "# Capital",
        "Visit [[z_player_facing/Locations/Capital/The Cauldron|The Cauldron]].",
        "![[z_player_facing/Locations/Capital/emblem.png]]",
      ].join("\n"),
    )
    writeFixtureFile(
      vault,
      "z_player_facing/Locations/Capital/The Cauldron.md",
      [
        "---",
        "publish: true",
        'pfn-source: "Locations/Capital/The Cauldron.md"',
        "---",
        "# The Cauldron",
        "Inside [[z_player_facing/Locations/Capital/Capital|Capital]].",
      ].join("\n"),
    )
    writeFixtureFile(vault, "z_player_facing/Locations/Capital/emblem.png", "png-bytes")

    const firstResult = syncVault({
      vaultDirectory: vault,
      contentDirectory: content,
      fallbackIndexPath: fallbackIndex,
    })

    assert.deepEqual(firstResult.missingReferences, [])
    assert.deepEqual(firstResult.disallowedReferences, [])
    assert.deepEqual(firstResult.playerFacingDrift, [])

    const capitalDest = join(content, "Locations/Capital/Capital.md")
    const cauldronDest = join(content, "Locations/Capital/The Cauldron.md")
    assert.match(
      readFileSync(capitalDest, "utf8"),
      /\[\[Locations\/Capital\/The Cauldron\|The Cauldron\]\]/,
    )
    assert.match(readFileSync(capitalDest, "utf8"), /!\[\[Locations\/Capital\/emblem\.png\]\]/)
    assert.doesNotMatch(readFileSync(capitalDest, "utf8"), /\[\[z_player_facing\//)
    assert.match(readFileSync(cauldronDest, "utf8"), /\[\[Locations\/Capital\/Capital\|Capital\]\]/)

    const past = new Date(Date.now() - 60_000)
    utimesSync(capitalDest, past, past)
    const mtimeBefore = statSync(capitalDest).mtimeMs

    const secondResult = syncVault({
      vaultDirectory: vault,
      contentDirectory: content,
      fallbackIndexPath: fallbackIndex,
    })
    assert.deepEqual(secondResult.playerFacingDrift, [])
    assert.equal(statSync(capitalDest).mtimeMs, mtimeBefore)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("parseSyncCliArgs enables Obsidian pre-sync locally and disables it in CI or with --no-obsidian", () => {
  const localDefault = parseSyncCliArgs([], {
    TIMESCAPE_VAULT: "/vault",
    TIMESCAPE_VAULT_NAME: "The Timescape",
  })
  assert.deepEqual(localDefault, {
    vaultPath: "/vault",
    vaultName: "The Timescape",
    timeoutMs: 25_000,
    useObsidian: true,
  })

  const ciDisabled = parseSyncCliArgs([], {
    TIMESCAPE_VAULT: "/vault",
    CI: "true",
  })
  assert.equal(ciDisabled.useObsidian, false)

  const ciFalseStillEnabled = parseSyncCliArgs([], {
    TIMESCAPE_VAULT: "/vault",
    CI: "false",
  })
  assert.equal(ciFalseStillEnabled.useObsidian, true)

  const ciZeroStillEnabled = parseSyncCliArgs([], {
    TIMESCAPE_VAULT: "/vault",
    CI: "0",
  })
  assert.equal(ciZeroStillEnabled.useObsidian, true)

  const flagOverride = parseSyncCliArgs(
    ["/custom-vault", "--vault-name", "Campaign", "--timeout=10", "--no-obsidian"],
    {
      TIMESCAPE_VAULT: "/vault",
      TIMESCAPE_VAULT_NAME: "Ignored",
    },
  )
  assert.deepEqual(flagOverride, {
    vaultPath: "/custom-vault",
    vaultName: "Campaign",
    timeoutMs: 10_000,
    useObsidian: false,
  })
})

test("sync-vault CLI executes local Obsidian pre-sync without top-level await deadlock", () => {
  const { root, vault, content } = createFixtureWorkspace()
  try {
    writeFixtureFile(vault, "Campaigns/Lore.md", "::pf\nPublic lore\n::/pf\n")
    writeFixtureFile(
      vault,
      "z_player_facing/Campaigns/Lore.md",
      '---\npublish: true\npfn-source: "Campaigns/Lore.md"\n---\nPublic lore\n',
    )
    writeFixtureFile(
      vault,
      "z_player_facing/index.md",
      "---\ntitle: Home\npublish: true\n---\nWelcome\n",
    )

    const result = spawnSync(process.execPath, ["scripts/sync-vault.mjs", vault], {
      encoding: "utf8",
      env: {
        ...process.env,
        CI: "",
        TIMESCAPE_CONTENT_DIR: content,
      },
    })

    assert.equal(result.status, 0, result.stderr)
    assert.doesNotMatch(result.stderr, /unsettled top-level await/i)
    assert.match(result.stdout, /Synced 2 player-facing Markdown pages\./)
    assert.ok(existsSync(join(content, "Campaigns/Lore.md")))
    assert.ok(existsSync(join(content, "index.md")))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("syncVault preserves vault git commit timestamps for clean files and source mtime for dirty files", () => {
  const { root, vault, content, fallbackIndex } = createFixtureWorkspace()
  try {
    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: "Test Author",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test Committer",
      GIT_COMMITTER_EMAIL: "test@example.com",
    }
    const runGit = (args, dateIso) => {
      const res = spawnSync("git", ["-C", vault, ...args], {
        encoding: "utf8",
        env: dateIso
          ? { ...gitEnv, GIT_AUTHOR_DATE: dateIso, GIT_COMMITTER_DATE: dateIso }
          : gitEnv,
      })
      assert.equal(res.status, 0, res.stderr)
    }

    runGit(["init"])
    writeFixtureFile(vault, "z_player_facing/Older.md", "---\npublish: true\n---\nOlder note\n")
    runGit(["add", "z_player_facing/Older.md"])
    runGit(["commit", "-m", "older"], "2026-01-10T12:00:00Z")

    writeFixtureFile(vault, "z_player_facing/Newer.md", "---\npublish: true\n---\nNewer note\n")
    runGit(["add", "z_player_facing/Newer.md"])
    runGit(["commit", "-m", "newer"], "2026-02-15T18:30:00Z")

    // Dirty uncommitted modification should use the filesystem mtime instead of commit date
    const dirtySource = writeFixtureFile(
      vault,
      "z_player_facing/Dirty.md",
      "---\npublish: true\n---\nInitial\n",
    )
    runGit(["add", "z_player_facing/Dirty.md"])
    runGit(["commit", "-m", "dirty base"], "2025-12-01T00:00:00Z")
    writeFixtureFile(
      vault,
      "z_player_facing/Dirty.md",
      "---\npublish: true\n---\nUncommitted edit\n",
    )
    const dirtyTime = new Date("2026-03-20T09:15:00Z")
    utimesSync(dirtySource, dirtyTime, dirtyTime)

    syncVault({
      vaultDirectory: vault,
      contentDirectory: content,
      fallbackIndexPath: fallbackIndex,
    })

    assert.equal(
      Math.round(statSync(join(content, "Older.md")).mtimeMs / 1000),
      Math.floor(Date.parse("2026-01-10T12:00:00Z") / 1000),
    )
    assert.equal(
      Math.round(statSync(join(content, "Newer.md")).mtimeMs / 1000),
      Math.floor(Date.parse("2026-02-15T18:30:00Z") / 1000),
    )
    assert.equal(
      Math.round(statSync(join(content, "Dirty.md")).mtimeMs / 1000),
      Math.floor(dirtyTime.getTime() / 1000),
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("syncVault strips gm-only and hidden layers, skips their assets, and normalizes camelCase pin keys", () => {
  const { root, vault, content, fallbackIndex } = createFixtureWorkspace()
  try {
    writeFixtureFile(
      vault,
      "z_player_facing/Atlas/Orden.md",
      [
        "---",
        "publish: true",
        "---",
        "```zoommap",
        "imageBases:",
        "  - path: z_Assets/Orden.jpg",
        "markers: z_Assets/Orden.markers.json",
        "```",
      ].join("\n"),
    )
    writeFixtureFile(vault, "z_Assets/Orden.jpg", "orden-bytes")
    writeFixtureFile(vault, "z_Assets/PublicSticker.svg", "public-svg")
    writeFixtureFile(vault, "z_Assets/SecretTrap.svg", "secret-svg")
    writeFixtureFile(vault, "z_Assets/PublicOverlay.png", "public-overlay")
    writeFixtureFile(vault, "z_Assets/GMOverlay.png", "gm-overlay")
    writeFixtureFile(
      vault,
      "z_Assets/Orden.markers.json",
      JSON.stringify({
        layers: [
          { id: "default", name: "Default", visible: true },
          { id: "gm-only", name: "GM Only", visible: false },
          { id: "hidden-notes", name: "Hidden Notes", visible: false },
        ],
        markers: [
          {
            id: "m_pub",
            type: "pin",
            layer: "default",
            x: 0.25,
            y: 0.5,
            iconKey: "pinRed",
            link: "Atlas/Capital",
            tooltip: "Capital",
          },
          {
            id: "m_sticker",
            type: "sticker",
            layer: "default",
            x: 0.3,
            y: 0.4,
            stickerPath: "z_Assets/PublicSticker.svg",
          },
          {
            id: "m_gm",
            type: "sticker",
            layer: "gm-only",
            x: 0.6,
            y: 0.7,
            stickerPath: "z_Assets/SecretTrap.svg",
            link: "GM_Notes/Ambush",
            tooltip: "SECRET AMBUSH SITE",
          },
        ],
        overlays: [
          { path: "z_Assets/PublicOverlay.png", visible: true },
          { id: "gm-secrets", path: "z_Assets/GMOverlay.png", visible: false },
        ],
        pinSizeOverrides: { pinRed: 36, pinBlue: 28 },
        secondScreen: { showGrids: true },
      }),
    )

    const result = syncVault({
      vaultDirectory: vault,
      contentDirectory: content,
      fallbackIndexPath: fallbackIndex,
    })

    assert.deepEqual(result.missingReferences, [])
    assert.deepEqual(result.disallowedReferences, [])
    assert.ok(existsSync(join(content, "z_Assets/PublicSticker.svg")))
    assert.ok(existsSync(join(content, "z_Assets/PublicOverlay.png")))
    assert.ok(!existsSync(join(content, "z_Assets/SecretTrap.svg")))
    assert.ok(!existsSync(join(content, "z_Assets/GMOverlay.png")))

    const syncedMarkers = JSON.parse(
      readFileSync(join(content, "z_Assets/Orden.markers.json"), "utf8"),
    )
    assert.equal(syncedMarkers.layers.length, 1)
    assert.equal(syncedMarkers.layers[0].id, "default")
    assert.equal(syncedMarkers.markers.length, 2)
    assert.equal(syncedMarkers.markers[0].iconKey, "pin-red")
    assert.deepEqual(syncedMarkers.pinSizeOverrides, { "pin-red": 36, "pin-blue": 28 })
    assert.equal("secondScreen" in syncedMarkers, false)
    assert.doesNotMatch(JSON.stringify(syncedMarkers), /gm-only|SECRET AMBUSH SITE/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("syncVault excludes z_Templates from content, prunes stale template files, and ignores template drift", () => {
  const { root, vault, content, fallbackIndex } = createFixtureWorkspace()
  try {
    writeFixtureFile(vault, "Campaigns/Lore.md", "---\npfn: true\n---\nPublic lore.\n")
    writeFixtureFile(
      vault,
      "z_player_facing/Campaigns/Lore.md",
      '---\npublish: true\npfn-source: "Campaigns/Lore.md"\n---\nPublic lore.\n',
    )

    writeFixtureFile(vault, "z_Templates/Hero.md", "::pf\nTemplate body\n::/pf\n")
    writeFixtureFile(
      vault,
      "z_player_facing/z_Templates/Hero.md",
      '---\npublish: true\npfn-source: "z_Templates/Hero.md"\n---\nTemplate body\n',
    )
    writeFixtureFile(vault, "z_Templates/Location.md", "::pf\nUnexported template\n::/pf\n")

    writeFixtureFile(content, "z_Templates/Old.md", "---\npublish: true\n---\nStale template\n")

    const result = syncVault({
      vaultDirectory: vault,
      contentDirectory: content,
      fallbackIndexPath: fallbackIndex,
    })

    assert.deepEqual(result.playerFacingDrift, [])
    assert.ok(existsSync(join(content, "Campaigns/Lore.md")))
    assert.ok(!existsSync(join(content, "z_Templates/Hero.md")))
    assert.ok(!existsSync(join(content, "z_Templates/Old.md")))
    assert.ok(!existsSync(join(content, "z_Templates")))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("syncVault resolves inline expressions from pfn-source frontmatter without GM leakage or drift", () => {
  const { root, vault, content, fallbackIndex } = createFixtureWorkspace()
  try {
    writeFixtureFile(
      vault,
      "Campaigns/Session Journals/2026-12-01.md",
      [
        "---",
        "victoriesEarnedThisSession: 0",
        "inWorldStartTime: Day 1 - Dusk",
        "inWorldEndTime: Day 1 - Dusk",
        "timePassedDays: 0",
        "timePassedHours: 0",
        "respites: 0",
        "gmSecretPrep: DO_NOT_LEAK_FRONTMATTER",
        "---",
        "",
        "::pf",
        "> [!infobox] Session Details",
        "> # `=this.file.name`",
        "> Type | Stat |",
        "> ---|---|",
        "> Victories earned (this session) | `INPUT[number:victoriesEarnedThisSession]` |",
        "> In-world start time | `INPUT[text(placeholder('Day 1 - Morning')):inWorldStartTime]` |",
        "> In-world end time | `INPUT[text(placeholder('Day 1 - Evening')):inWorldEndTime]` |",
        "> Days elapsed | `INPUT[number:timePassedDays]` |",
        "> Hours elapsed | `INPUT[number:timePassedHours]` |",
        "> Respites | `INPUT[number:respites]` |",
        "::/pf",
        "",
        "DO_NOT_LEAK_BODY",
      ].join("\n"),
    )

    writeFixtureFile(
      vault,
      "z_player_facing/Campaigns/Session Journals/2026-12-01.md",
      [
        "---",
        "publish: true",
        'pfn-source: "Campaigns/Session Journals/2026-12-01.md"',
        "---",
        "",
        "> [!infobox] Session Details",
        "> # `=this.file.name`",
        "> Type | Stat |",
        "> ---|---|",
        "> Victories earned (this session) | `INPUT[number:victoriesEarnedThisSession]` |",
        "> In-world start time | `INPUT[text(placeholder('Day 1 - Morning')):inWorldStartTime]` |",
        "> In-world end time | `INPUT[text(placeholder('Day 1 - Evening')):inWorldEndTime]` |",
        "> Days elapsed | `INPUT[number:timePassedDays]` |",
        "> Hours elapsed | `INPUT[number:timePassedHours]` |",
        "> Respites | `INPUT[number:respites]` |",
      ].join("\n"),
    )

    const result = syncVault({
      vaultDirectory: vault,
      contentDirectory: content,
      fallbackIndexPath: fallbackIndex,
    })

    assert.deepEqual(result.playerFacingDrift, [])
    const synced = readFileSync(join(content, "Campaigns/Session Journals/2026-12-01.md"), "utf8")
    assert.match(synced, /> # 2026-12-01/)
    assert.match(synced, /> Victories earned \(this session\) \| 0 \|/)
    assert.match(synced, /> In-world start time \| Day 1 - Dusk \|/)
    assert.match(synced, /> Respites \| 0 \|/)
    assert.doesNotMatch(synced, /INPUT\[|=this\./)
    assert.doesNotMatch(synced, /DO_NOT_LEAK_FRONTMATTER|DO_NOT_LEAK_BODY/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("syncVault publishes renamed Obsidian notes under canonical pfn-source paths and excludes notes moved to z_Templates", () => {
  const { root, vault, content, fallbackIndex } = createFixtureWorkspace()
  try {
    writeFixtureFile(
      vault,
      "Campaigns/Heroes/Kamandar-e Siyah.md",
      "::pf\nPublic bio.\n::/pf\n\nGM SECRET NOTES\n",
    )
    writeFixtureFile(
      vault,
      "z_player_facing/Campaigns/Heroes/Rob.md",
      '---\npublish: true\npfn-source: "Campaigns/Heroes/Kamandar-e Siyah.md"\n---\n\nPublic bio.\n',
    )

    writeFixtureFile(vault, "z_Templates/Moved.md", "::pf\nMoved template.\n::/pf\n")
    writeFixtureFile(
      vault,
      "z_player_facing/OldMoved.md",
      '---\npublish: true\npfn-source: "z_Templates/Moved.md"\n---\n\nMoved template.\n',
    )

    writeFixtureFile(content, "Campaigns/Heroes/Rob.md", "---\npublish: true\n---\nOld Rob.\n")

    const result = syncVault({
      vaultDirectory: vault,
      contentDirectory: content,
      fallbackIndexPath: fallbackIndex,
    })

    assert.deepEqual(result.playerFacingDrift, [])
    assert.ok(existsSync(join(content, "Campaigns/Heroes/Kamandar-e Siyah.md")))
    assert.ok(!existsSync(join(content, "Campaigns/Heroes/Rob.md")))
    assert.ok(!existsSync(join(content, "OldMoved.md")))
    const synced = readFileSync(join(content, "Campaigns/Heroes/Kamandar-e Siyah.md"), "utf8")
    assert.doesNotMatch(synced, /GM SECRET NOTES/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("syncVault remaps stale player-facing links and map markers after Obsidian renames and moves", () => {
  const { root, vault, content, fallbackIndex } = createFixtureWorkspace()
  try {
    writeFixtureFile(
      vault,
      "Campaigns/The Condemned/Locations/Capital/Abbey of Saint Iphicrates.md",
      "::pf\nPublic abbey description.\n::/pf\n",
    )
    writeFixtureFile(
      vault,
      "z_player_facing/Campaigns/The Condemned/Locations/Abbey of Saint Iphicrates.md",
      '---\npublish: true\npfn-source: "Campaigns/The Condemned/Locations/Capital/Abbey of Saint Iphicrates.md"\n---\n\nPublic abbey description.\n',
    )

    writeFixtureFile(
      vault,
      "Campaigns/The Condemned/Heroes/Lucien Vale.md",
      "::pf\nPublic hero bio.\n::/pf\n",
    )
    writeFixtureFile(
      vault,
      "z_player_facing/Campaigns/The Condemned/Heroes/Scott.md",
      '---\npublish: true\npfn-source: "Campaigns/The Condemned/Heroes/Lucien Vale.md"\n---\n\nPublic hero bio.\n',
    )

    const journalBody = [
      "[[z_player_facing/Campaigns/The Condemned/Heroes/Scott|Lucien]] forged a note before visiting [[z_player_facing/Campaigns/The Condemned/Locations/Abbey of Saint Iphicrates|the Abbey]].",
      "",
      "Also see [Scott](z_player_facing/Campaigns/The%20Condemned/Heroes/Scott.md).",
    ].join("\n")

    writeFixtureFile(
      vault,
      "Campaigns/The Condemned/Session Journals/2026-12-01.md",
      `::pf\n${journalBody}\n::/pf\n`,
    )
    writeFixtureFile(
      vault,
      "z_player_facing/Campaigns/The Condemned/Session Journals/2026-12-01.md",
      `---\npublish: true\npfn-source: "Campaigns/The Condemned/Session Journals/2026-12-01.md"\n---\n\n${journalBody}\n`,
    )

    writeFixtureFile(
      vault,
      "Campaigns/The Condemned/Locations/Capital/Capital.md",
      "::pf\n```zoommap\nimageBases:\n  - path: z_Assets/Capital.png\n```\n::/pf\n",
    )
    writeFixtureFile(
      vault,
      "z_player_facing/Campaigns/The Condemned/Locations/Capital/Capital.md",
      '---\npublish: true\npfn-source: "Campaigns/The Condemned/Locations/Capital/Capital.md"\n---\n\n```zoommap\nimageBases:\n  - path: z_Assets/Capital.png\n```\n',
    )
    writeFixtureFile(vault, "z_Assets/Capital.png", "png-bytes")
    writeFixtureFile(
      vault,
      "z_Assets/Capital.png.markers.json",
      JSON.stringify({
        layers: [{ id: "default", name: "Default", visible: true }],
        markers: [
          {
            id: "abbey",
            layer: "default",
            link: "z_player_facing/Campaigns/The Condemned/Locations/Abbey of Saint Iphicrates",
          },
        ],
      }),
    )

    const result = syncVault({
      vaultDirectory: vault,
      contentDirectory: content,
      fallbackIndexPath: fallbackIndex,
    })

    assert.deepEqual(result.playerFacingDrift, [])
    const syncedJournal = readFileSync(
      join(content, "Campaigns/The Condemned/Session Journals/2026-12-01.md"),
      "utf8",
    )
    assert.match(syncedJournal, /\[\[Campaigns\/The Condemned\/Heroes\/Lucien Vale\|Lucien\]\]/)
    assert.match(
      syncedJournal,
      /\[\[Campaigns\/The Condemned\/Locations\/Capital\/Abbey of Saint Iphicrates\|the Abbey\]\]/,
    )
    assert.match(
      syncedJournal,
      /\[Scott\]\(Campaigns\/The%20Condemned\/Heroes\/Lucien%20Vale\.md\)/,
    )
    assert.doesNotMatch(syncedJournal, /z_player_facing\//)

    const syncedMarkers = JSON.parse(
      readFileSync(join(content, "z_Assets/Capital.png.markers.json"), "utf8"),
    )
    assert.equal(
      syncedMarkers.markers[0].link,
      "Campaigns/The Condemned/Locations/Capital/Abbey of Saint Iphicrates",
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("syncVault copies extra overrides files when absent from vault and lets vault files win", () => {
  const { root, vault, content, fallbackIndex } = createFixtureWorkspace()
  try {
    writeFixtureFile(
      root,
      "overrides/About/index.md",
      "---\ntitle: About\npublish: true\n---\n\nOverride About\n",
    )

    syncVault({
      vaultDirectory: vault,
      contentDirectory: content,
      fallbackIndexPath: fallbackIndex,
    })

    const aboutPath = join(content, "About", "index.md")
    assert.ok(existsSync(aboutPath))
    assert.match(readFileSync(aboutPath, "utf8"), /Override About/)

    writeFixtureFile(
      vault,
      "z_player_facing/About/index.md",
      "---\ntitle: About\npublish: true\n---\n\nVault About\n",
    )

    syncVault({
      vaultDirectory: vault,
      contentDirectory: content,
      fallbackIndexPath: fallbackIndex,
    })

    assert.match(readFileSync(aboutPath, "utf8"), /Vault About/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
