import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { dirname, join, posix, relative, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import {
  ALLOWED_ASSET_EXTENSIONS,
  buildShortestPathIndex,
  extractAssetReferences,
  isAllowedAssetFile,
  resolveAssetPath,
} from "./vault/assets.mjs"
import { readVaultGitTimestamps } from "./vault/git-timestamps.mjs"
import {
  extractMarkerDataAssetRefs,
  GM_LAYER_PATTERN,
  isHiddenOrGmLayer,
  normalizeMapIconKey,
  sanitizeMarkerDataForPlayers,
} from "./vault/maps.mjs"
import {
  remapPublishedLink,
  resolveLatestSessionTokens,
  resolveObsidianInlineFields,
  resolvePublishedRelPath,
  rewritePlayerFacingLinks,
  transformPlayerFacingMarkdown,
} from "./vault/markdown.mjs"
import { checkPlayerFacingSync, extractPlayerFacingContent } from "./vault/pfn.mjs"
import {
  DEFAULT_ALLOWED_ASSET_DIRS,
  DEFAULT_IGNORED_PLAYER_FACING_DIRS,
  DEFAULT_PLAYER_FACING_DIR,
  isInIgnoredDir,
  isWithinDirectory,
  normalizeReference,
  parseAllowedAssetDirs,
  pruneEmptyDirectories,
  walkFiles,
} from "./vault/utils.mjs"

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const siteDirectory = resolve(scriptDirectory, "..")

export {
  ALLOWED_ASSET_EXTENSIONS,
  checkPlayerFacingSync,
  DEFAULT_ALLOWED_ASSET_DIRS,
  DEFAULT_IGNORED_PLAYER_FACING_DIRS,
  DEFAULT_PLAYER_FACING_DIR,
  extractAssetReferences,
  extractPlayerFacingContent,
  GM_LAYER_PATTERN,
  isAllowedAssetFile,
  isHiddenOrGmLayer,
  normalizeMapIconKey,
  normalizeReference,
  readVaultGitTimestamps,
  remapPublishedLink,
  resolveLatestSessionTokens,
  resolveObsidianInlineFields,
  resolvePublishedRelPath,
  rewritePlayerFacingLinks,
  sanitizeMarkerDataForPlayers,
}

/**
 * Sync player-facing Markdown notes, referenced assets, and sanitized Zoom Map marker JSONs
 * from the Obsidian vault into Quartz `content/`, reconciling files cleanly without leakage.
 */
export function syncVault({
  vaultDirectory,
  contentDirectory = process.env.TIMESCAPE_CONTENT_DIR
    ? resolve(process.env.TIMESCAPE_CONTENT_DIR)
    : join(siteDirectory, "content"),
  playerFacingDirName = DEFAULT_PLAYER_FACING_DIR,
  allowedAssetDirs = parseAllowedAssetDirs(process.env.TIMESCAPE_ASSET_DIRS),
  ignoredPlayerFacingDirs = DEFAULT_IGNORED_PLAYER_FACING_DIRS,
  fallbackIndexPath = join(siteDirectory, "overrides", "index.md"),
  overridesDirectory = fallbackIndexPath
    ? dirname(resolve(fallbackIndexPath))
    : join(siteDirectory, "overrides"),
} = {}) {
  if (!vaultDirectory) {
    throw new Error("Vault directory is required.")
  }

  const resolvedVault = resolve(vaultDirectory)
  if (!existsSync(resolvedVault) || !statSync(resolvedVault).isDirectory()) {
    throw new Error(`Vault directory not found: ${resolvedVault}`)
  }

  const playerFacingDirectory = resolve(resolvedVault, ...playerFacingDirName.split("/"))
  if (!existsSync(playerFacingDirectory) || !statSync(playerFacingDirectory).isDirectory()) {
    throw new Error(`Player-facing directory not found: ${playerFacingDirectory}`)
  }

  const resolvedContent = resolve(contentDirectory)
  const allowedAssetDirPaths = allowedAssetDirs.map((dir) =>
    resolve(resolvedVault, ...dir.replaceAll("\\", "/").split("/").filter(Boolean)),
  )

  // 1. Collect player-facing files (excluding ignored directories such as z_Templates)
  const playerFacingFiles = walkFiles(playerFacingDirectory).filter((sourceFile) => {
    const relPosix = relative(playerFacingDirectory, sourceFile).replaceAll("\\", "/")
    return !isInIgnoredDir(relPosix, ignoredPlayerFacingDirs)
  })

  const desiredFiles = new Map()
  const publishedPathRemap = new Map()
  const sourceRelByPath = new Map()
  for (const sourceFile of playerFacingFiles) {
    const relPosix = relative(playerFacingDirectory, sourceFile).replaceAll("\\", "/")
    let destRelPosix = relPosix
    if (posix.extname(relPosix.toLowerCase()) === ".md") {
      const rawMarkdown = readFileSync(sourceFile, "utf8")
      destRelPosix = resolvePublishedRelPath(rawMarkdown, relPosix, {
        vaultDirectory: resolvedVault,
        ignoredDirs: ignoredPlayerFacingDirs,
      })
      if (destRelPosix === null) continue
      if (relPosix !== destRelPosix) {
        publishedPathRemap.set(relPosix, destRelPosix)
      }
    }

    const existing = desiredFiles.get(destRelPosix)
    if (!existing || relPosix === destRelPosix) {
      desiredFiles.set(destRelPosix, sourceFile)
      sourceRelByPath.set(sourceFile, { sourceRelPosix: relPosix, destRelPosix })
    }
  }

  const markdownFiles = [...desiredFiles.entries()]
    .filter(([relPosix]) => posix.extname(relPosix.toLowerCase()) === ".md")
    .map(([, sourcePath]) => sourcePath)

  if (!desiredFiles.has("index.md") && fallbackIndexPath && existsSync(fallbackIndexPath)) {
    desiredFiles.set("index.md", resolve(fallbackIndexPath))
  }

  if (
    overridesDirectory &&
    existsSync(overridesDirectory) &&
    statSync(overridesDirectory).isDirectory()
  ) {
    const resolvedOverrides = resolve(overridesDirectory)
    for (const overrideFile of walkFiles(resolvedOverrides)) {
      const relPosix = relative(resolvedOverrides, overrideFile).replaceAll("\\", "/")
      if (!desiredFiles.has(relPosix)) {
        desiredFiles.set(relPosix, overrideFile)
      }
    }
  }

  // 2. Transform Markdown once and resolve referenced assets & Zoom Map sidecars
  const shortestPathIndex = buildShortestPathIndex([playerFacingDirectory, ...allowedAssetDirPaths])
  const context = {
    vaultDirectory: resolvedVault,
    playerFacingDirectory,
    allowedAssetDirPaths,
    shortestPathIndex,
  }

  const requiredAssets = new Set()
  const resolvedMarkers = new Map()
  const missingReferences = new Set()
  const disallowedReferences = new Set()
  const transformedMarkdownByPath = new Map()

  const getTransformedMarkdown = (sourcePath) => {
    let cached = transformedMarkdownByPath.get(sourcePath)
    if (cached === undefined) {
      const relInfo = sourceRelByPath.get(sourcePath)
      const transformed = transformPlayerFacingMarkdown(readFileSync(sourcePath, "utf8"), {
        sourcePath,
        vaultDirectory: resolvedVault,
        playerFacingDirName,
        pathRemap: publishedPathRemap,
        sourceRelPosix: relInfo?.sourceRelPosix ?? null,
        destRelPosix: relInfo?.destRelPosix ?? null,
      })
      cached = resolveLatestSessionTokens(transformed, desiredFiles.keys())
      transformedMarkdownByPath.set(sourcePath, cached)
    }
    return cached
  }

  const recordResolution = (resolution, isMarker = false) => {
    if (resolution.status === "ok") {
      requiredAssets.add(resolution.path)
      if (isMarker) resolvedMarkers.set(resolution.path, resolution.path)
    } else if (resolution.status === "disallowed") {
      disallowedReferences.add(resolution.reference)
    } else {
      missingReferences.add(resolution.reference)
    }
  }

  for (const markdownFile of markdownFiles) {
    const sourceMarkdown = getTransformedMarkdown(markdownFile)
    const { assetRefs, markerRefs } = extractAssetReferences(sourceMarkdown)

    for (const ref of assetRefs) {
      recordResolution(resolveAssetPath(ref, markdownFile, context), false)
    }

    for (const ref of markerRefs) {
      recordResolution(resolveAssetPath(ref, markdownFile, context), true)
    }
  }

  // 3. Sanitize Zoom Map marker JSONs and collect sticker/base/overlay assets
  const sanitizedMarkerBytes = new Map()
  for (const markerFile of resolvedMarkers.keys()) {
    try {
      const parsedMarkerData = JSON.parse(readFileSync(markerFile, "utf8"))
      const sanitizedMarkerData = sanitizeMarkerDataForPlayers(parsedMarkerData, {
        pathRemap: publishedPathRemap,
        playerFacingDirName,
      })
      sanitizedMarkerBytes.set(
        markerFile,
        Buffer.from(`${JSON.stringify(sanitizedMarkerData, null, 2)}\n`, "utf8"),
      )
      for (const ref of extractMarkerDataAssetRefs(sanitizedMarkerData)) {
        recordResolution(resolveAssetPath(ref, markerFile, context), false)
      }
    } catch {
      // Malformed marker JSON is reported by the Quartz build / map checks
    }
  }

  let copiedExtraAssets = 0
  for (const sourceAsset of requiredAssets) {
    if (isWithinDirectory(sourceAsset, playerFacingDirectory)) continue
    const relPosix = relative(resolvedVault, sourceAsset).replaceAll("\\", "/")
    desiredFiles.set(relPosix, sourceAsset)
    copiedExtraAssets++
  }

  // 4. Reconcile destination files in content/ while preserving vault git timestamps
  const { commitTimes, dirtyPaths } = readVaultGitTimestamps(resolvedVault, playerFacingDirName)

  mkdirSync(resolvedContent, { recursive: true })

  for (const [relPosix, sourcePath] of desiredFiles) {
    const destPath = join(resolvedContent, ...relPosix.split("/"))
    const isMarkdown = posix.extname(relPosix.toLowerCase()) === ".md"
    const sourceBytes = isMarkdown
      ? Buffer.from(getTransformedMarkdown(sourcePath), "utf8")
      : (sanitizedMarkerBytes.get(sourcePath) ?? readFileSync(sourcePath))
    const vaultRelPosix = isWithinDirectory(sourcePath, resolvedVault)
      ? relative(resolvedVault, sourcePath).replaceAll("\\", "/")
      : null
    const gitTimeMs =
      vaultRelPosix && !dirtyPaths.has(vaultRelPosix) ? commitTimes.get(vaultRelPosix) : undefined
    const targetMtime = gitTimeMs !== undefined ? new Date(gitTimeMs) : statSync(sourcePath).mtime

    if (existsSync(destPath)) {
      const existingStat = statSync(destPath)
      if (existingStat.isFile()) {
        if (readFileSync(destPath).equals(sourceBytes)) {
          if (gitTimeMs !== undefined && Math.abs(existingStat.mtimeMs - gitTimeMs) > 1000) {
            utimesSync(destPath, targetMtime, targetMtime)
          }
          continue
        }
      } else {
        rmSync(destPath, { recursive: true, force: true })
      }
    }
    mkdirSync(dirname(destPath), { recursive: true })
    writeFileSync(destPath, sourceBytes)
    utimesSync(destPath, targetMtime, targetMtime)
  }

  for (const existingFile of walkFiles(resolvedContent, { skipDotDirectories: false })) {
    const relPosix = relative(resolvedContent, existingFile).replaceAll("\\", "/")
    if (!desiredFiles.has(relPosix)) {
      rmSync(existingFile, { force: true })
    }
  }

  pruneEmptyDirectories(resolvedContent, resolvedContent)

  const copiedPages = [...desiredFiles.keys()].filter(
    (relPath) => posix.extname(relPath.toLowerCase()) === ".md",
  ).length

  // 5. Check for PFN export drift against vault notes
  const playerFacingDrift = checkPlayerFacingSync({
    vaultDirectory: resolvedVault,
    playerFacingDirectory,
    playerFacingDirName,
    allowedAssetDirPaths,
    ignoredDirs: ignoredPlayerFacingDirs,
  })

  return {
    copiedPages,
    copiedAssets: copiedExtraAssets,
    missingReferences: [...missingReferences].sort(),
    disallowedReferences: [...disallowedReferences].sort(),
    playerFacingDrift,
  }
}

function isTruthyCi(raw) {
  if (raw === undefined) return false
  const normalized = String(raw).trim().toLowerCase()
  return normalized !== "" && normalized !== "0" && normalized !== "false"
}

export function parseSyncCliArgs(argv, env = process.env) {
  let vaultPath
  let vaultName
  let timeoutSeconds = 25
  let noObsidian = false

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--") continue

    if (arg === "--no-obsidian") {
      noObsidian = true
    } else if (arg === "--vault-name") {
      vaultName = argv[++i]
    } else if (arg.startsWith("--vault-name=")) {
      vaultName = arg.slice("--vault-name=".length)
    } else if (arg === "--timeout") {
      timeoutSeconds = Number(argv[++i])
    } else if (arg.startsWith("--timeout=")) {
      timeoutSeconds = Number(arg.slice("--timeout=".length))
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`)
    } else if (!vaultPath) {
      vaultPath = arg
    } else {
      throw new Error(`Unexpected argument: ${arg}`)
    }
  }

  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds < 0) {
    throw new Error("--timeout must be a non-negative number of seconds.")
  }

  return {
    vaultPath: vaultPath ?? env.TIMESCAPE_VAULT,
    vaultName: vaultName?.trim() || env.TIMESCAPE_VAULT_NAME?.trim() || undefined,
    timeoutMs: timeoutSeconds * 1000,
    useObsidian: !noObsidian && !isTruthyCi(env.CI),
  }
}

async function main() {
  let parsed
  try {
    parsed = parseSyncCliArgs(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }

  if (!parsed.vaultPath || !parsed.vaultPath.trim()) {
    console.error(
      "Vault path is required. Pass it as an argument (`npm run sync:vault -- <path>`) or set TIMESCAPE_VAULT.",
    )
    process.exit(1)
  }

  if (parsed.useObsidian) {
    let pfnResult
    try {
      const { ensurePlayerFacingSynced } = await import("./ensure-pfn-synced.mjs")
      pfnResult = await ensurePlayerFacingSynced({
        vaultDirectory: parsed.vaultPath,
        vaultName: parsed.vaultName,
        allowedAssetDirs: parseAllowedAssetDirs(process.env.TIMESCAPE_ASSET_DIRS),
        timeoutMs: parsed.timeoutMs,
      })
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error))
      process.exit(1)
    }

    if (pfnResult.status === "synced") {
      console.log("Player-facing exports synced via Obsidian.")
    } else if (pfnResult.status === "stale") {
      if (pfnResult.lastCommandError) {
        console.error(`Obsidian CLI error: ${pfnResult.lastCommandError}`)
      }
      console.error(
        `Player-facing export drift detected (open Obsidian and run 'Player Facing Notes: Sync vault', or pass --no-obsidian to sync ${DEFAULT_PLAYER_FACING_DIR}/ directly):`,
      )
      for (const issue of pfnResult.drift) {
        console.error(`- ${issue}`)
      }
      process.exit(1)
    }
  }

  let result
  try {
    result = syncVault({ vaultDirectory: parsed.vaultPath })
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }

  console.log(`Synced ${result.copiedPages} player-facing Markdown pages.`)
  console.log(`Copied ${result.copiedAssets} referenced assets.`)

  if (result.disallowedReferences.length > 0) {
    console.error("Blocked references outside allowed player-facing/asset directories:")
    for (const reference of result.disallowedReferences) {
      console.error(`- ${reference}`)
    }
    process.exitCode = 1
  }

  if (result.missingReferences.length > 0) {
    console.error("Missing references:")
    for (const reference of result.missingReferences) {
      console.error(`- ${reference}`)
    }
    process.exitCode = 1
  }

  if (result.playerFacingDrift.length > 0) {
    console.error(
      `Player-facing export drift detected (re-sync in Obsidian with Player Facing Notes, then commit and push ${DEFAULT_PLAYER_FACING_DIR}/):`,
    )
    for (const issue of result.playerFacingDrift) {
      console.error(`- ${issue}`)
    }
    process.exitCode = 1
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
