import { existsSync, readFileSync, statSync } from "node:fs"
import { join, posix, relative, resolve } from "node:path"
import { rewritePlayerFacingLinks } from "./markdown.mjs"
import {
  DEFAULT_IGNORED_PLAYER_FACING_DIRS,
  DEFAULT_PLAYER_FACING_DIR,
  hasDotSegment,
  isInIgnoredDir,
  isWithinDirectory,
  splitFrontmatter,
  walkFiles,
} from "./utils.mjs"

const DEFAULT_PFN_OPEN_MARKER = "::pf"
const DEFAULT_PFN_CLOSE_MARKER = "::/pf"
const DEFAULT_PFN_WHOLE_NOTE_PROPERTY = "pfn"

/**
 * Load Obsidian Player Facing Notes plugin settings from `.obsidian/plugins/player-facing-notes/data.json`.
 */
export function loadPfnPluginConfig(vaultDirectory) {
  const defaults = {
    openMarker: DEFAULT_PFN_OPEN_MARKER,
    closeMarker: DEFAULT_PFN_CLOSE_MARKER,
    wholeNoteProperty: DEFAULT_PFN_WHOLE_NOTE_PROPERTY,
    excludedFolders: [],
  }

  const configPath = join(
    vaultDirectory,
    ".obsidian",
    "plugins",
    "player-facing-notes",
    "data.json",
  )
  if (!existsSync(configPath)) return defaults

  try {
    if (!statSync(configPath).isFile()) return defaults
    const parsed = JSON.parse(readFileSync(configPath, "utf8"))
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return defaults

    const pickString = (candidates, fallback) => {
      for (const value of candidates) {
        if (typeof value === "string" && value.trim().length > 0) return value.trim()
      }
      return fallback
    }

    const rawExcluded = Array.isArray(parsed.excludedFolders)
      ? parsed.excludedFolders
      : Array.isArray(parsed.ignoreFolders)
        ? parsed.ignoreFolders
        : []

    const excludedFolders = rawExcluded
      .filter((entry) => typeof entry === "string")
      .map((entry) =>
        entry
          .trim()
          .replaceAll("\\", "/")
          .replace(/^(?:\.\/|\/)+|\/+$/g, ""),
      )
      .filter(Boolean)

    return {
      openMarker: pickString([parsed.openMarker, parsed.startMarker], defaults.openMarker),
      closeMarker: pickString([parsed.closeMarker, parsed.endMarker], defaults.closeMarker),
      wholeNoteProperty: pickString(
        [parsed.wholeNoteProperty, parsed.frontmatterProperty],
        defaults.wholeNoteProperty,
      ),
      excludedFolders,
    }
  } catch {
    return defaults
  }
}

/**
 * Extract `::pf` blocks or whole-note `pfn: true` content from an Obsidian vault note.
 */
export function extractPlayerFacingContent(sourceMarkdown, options = {}) {
  const openMarker = options.openMarker ?? DEFAULT_PFN_OPEN_MARKER
  const closeMarker = options.closeMarker ?? DEFAULT_PFN_CLOSE_MARKER
  const wholeNoteProperty = options.wholeNoteProperty ?? DEFAULT_PFN_WHOLE_NOTE_PROPERTY

  const { frontmatter, body } = splitFrontmatter(sourceMarkdown)
  const rawFlag = frontmatter?.[wholeNoteProperty]
  const isWholeNote =
    rawFlag === true || (typeof rawFlag === "string" && rawFlag.trim().toLowerCase() === "true")

  const lines = body.split("\n")
  let activeFence = null
  let inPf = false
  let hasMarkers = false
  let currentBlock = []
  const blocks = []
  const wholeNoteLines = []

  for (const line of lines) {
    if (activeFence) {
      const closePattern = new RegExp(`^\\s*${activeFence.char}{${activeFence.length},}\\s*$`)
      if (closePattern.test(line)) {
        activeFence = null
      }
      if (isWholeNote) {
        wholeNoteLines.push(line)
      } else if (inPf) {
        currentBlock.push(line)
      }
      continue
    }

    const trimmed = line.trim()
    if (trimmed === openMarker) {
      hasMarkers = true
      if (!inPf) {
        inPf = true
        currentBlock = []
      }
      continue
    }

    if (trimmed === closeMarker) {
      if (inPf) {
        inPf = false
        blocks.push(currentBlock.join("\n"))
        currentBlock = []
      }
      continue
    }

    const openMatch = line.match(/^\s*(`{3,}|~{3,})(.*)$/)
    if (openMatch) {
      const fence = openMatch[1]
      activeFence = {
        char: fence[0],
        length: fence.length,
      }
    }

    if (isWholeNote) {
      wholeNoteLines.push(line)
    } else if (inPf) {
      currentBlock.push(line)
    }
  }

  if (inPf && currentBlock.length > 0) {
    blocks.push(currentBlock.join("\n"))
  }

  const nonEmptyBlocks = blocks.map((block) => block.trim()).filter((block) => block.length > 0)
  const hasPlayerFacing = isWholeNote || (hasMarkers && nonEmptyBlocks.length > 0)
  const extractedBody = isWholeNote ? wholeNoteLines.join("\n").trim() : nonEmptyBlocks.join("\n\n")

  return {
    hasPlayerFacing,
    isWholeNote,
    hasMarkers,
    body: extractedBody,
  }
}

function normalizeComparableBody(text) {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

function unwrapWikilinks(text) {
  return text.replace(/(?<!!)\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_match, target, alias) => {
    const label = alias ?? target.split("#")[0].split("/").pop() ?? ""
    return label.trim()
  })
}

function playerFacingBodiesMatch(
  expectedBody,
  exportedBody,
  playerFacingDirName = DEFAULT_PLAYER_FACING_DIR,
) {
  const normalizedExpected = rewritePlayerFacingLinks(expectedBody, playerFacingDirName)
  const normalizedExported = rewritePlayerFacingLinks(exportedBody, playerFacingDirName)
  if (normalizeComparableBody(normalizedExpected) === normalizeComparableBody(normalizedExported)) {
    return true
  }
  return (
    normalizeComparableBody(unwrapWikilinks(normalizedExpected)) ===
    normalizeComparableBody(unwrapWikilinks(normalizedExported))
  )
}

/**
 * Detect drift between Obsidian vault notes and their exported copies under `z_player_facing/`.
 */
export function checkPlayerFacingSync({
  vaultDirectory,
  playerFacingDirectory,
  playerFacingDirName = DEFAULT_PLAYER_FACING_DIR,
  allowedAssetDirPaths = [],
  ignoredDirs = DEFAULT_IGNORED_PLAYER_FACING_DIRS,
}) {
  const pluginConfig = loadPfnPluginConfig(vaultDirectory)
  const effectiveIgnoredDirs = [...pluginConfig.excludedFolders, ...ignoredDirs]
  const driftIssues = []
  const exportedBySource = new Map()

  const exportedMarkdownFiles = walkFiles(playerFacingDirectory).filter(
    (file) => posix.extname(file.toLowerCase()) === ".md",
  )

  for (const exportedFile of exportedMarkdownFiles) {
    const relFromPlayerFacing = relative(playerFacingDirectory, exportedFile).replaceAll("\\", "/")
    if (isInIgnoredDir(relFromPlayerFacing, effectiveIgnoredDirs)) continue

    const exportedRel = relative(vaultDirectory, exportedFile).replaceAll("\\", "/")
    const { frontmatter, body: exportedBody } = splitFrontmatter(readFileSync(exportedFile, "utf8"))
    const rawSource = frontmatter?.["pfn-source"]
    if (typeof rawSource !== "string" || rawSource.trim().length === 0) continue

    const sourceRel = rawSource
      .trim()
      .replaceAll("\\", "/")
      .replace(/^(?:\.\/|\/)+/, "")
      .replace(/\/{2,}/g, "/")
    if (isInIgnoredDir(sourceRel, effectiveIgnoredDirs)) continue

    const sourcePath = resolve(vaultDirectory, ...sourceRel.split("/"))

    if (
      !sourceRel ||
      hasDotSegment(sourceRel) ||
      !isWithinDirectory(sourcePath, vaultDirectory) ||
      !existsSync(sourcePath) ||
      !statSync(sourcePath).isFile()
    ) {
      driftIssues.push(`${exportedRel}: references missing pfn-source "${sourceRel}"`)
      continue
    }

    exportedBySource.set(sourceRel, exportedRel)
    const extracted = extractPlayerFacingContent(readFileSync(sourcePath, "utf8"), pluginConfig)

    if (!extracted.hasPlayerFacing) {
      driftIssues.push(
        `${exportedRel}: stale export because "${sourceRel}" no longer has player-facing content`,
      )
    } else if (!playerFacingBodiesMatch(extracted.body, exportedBody, playerFacingDirName)) {
      driftIssues.push(`${exportedRel}: out of date with "${sourceRel}"`)
    }
  }

  const vaultMarkdownFiles = walkFiles(vaultDirectory).filter(
    (file) => posix.extname(file.toLowerCase()) === ".md",
  )

  for (const sourceFile of vaultMarkdownFiles) {
    if (
      isWithinDirectory(sourceFile, playerFacingDirectory) ||
      allowedAssetDirPaths.some((dir) => isWithinDirectory(sourceFile, dir))
    ) {
      continue
    }

    const sourceRel = relative(vaultDirectory, sourceFile).replaceAll("\\", "/")
    if (isInIgnoredDir(sourceRel, effectiveIgnoredDirs)) {
      continue
    }

    if (exportedBySource.has(sourceRel)) continue

    const extracted = extractPlayerFacingContent(readFileSync(sourceFile, "utf8"), pluginConfig)
    if (extracted.hasPlayerFacing) {
      driftIssues.push(
        `${sourceRel}: has player-facing content not exported to ${playerFacingDirName}/`,
      )
    }
  }

  return driftIssues.sort()
}
