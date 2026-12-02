import { spawnSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { dirname, isAbsolute, join, posix, relative, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { parse as parseYaml } from "yaml"

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const siteDirectory = resolve(scriptDirectory, "..")

export const ALLOWED_ASSET_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".avif",
  ".svg",
  ".ico",
  ".bmp",
  ".pdf",
  ".mp3",
  ".wav",
  ".ogg",
  ".m4a",
  ".mp4",
  ".webm",
])

export const DEFAULT_PLAYER_FACING_DIR = "z_player_facing"
export const DEFAULT_ALLOWED_ASSET_DIRS = ["z_Assets"]
export const DEFAULT_IGNORED_PLAYER_FACING_DIRS = ["z_Templates"]
const DEFAULT_PFN_OPEN_MARKER = "::pf"
const DEFAULT_PFN_CLOSE_MARKER = "::/pf"
const DEFAULT_PFN_WHOLE_NOTE_PROPERTY = "pfn"

function normalizeFolderEntry(folder) {
  return String(folder ?? "")
    .trim()
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/|\/)+|\/+$/g, "")
    .toLowerCase()
}

function isInIgnoredDir(relPosixPath, ignoredDirs) {
  if (!relPosixPath || !Array.isArray(ignoredDirs) || ignoredDirs.length === 0) return false
  const normalizedPath = normalizeFolderEntry(relPosixPath)
  return ignoredDirs.some((dir) => {
    const normalizedDir = normalizeFolderEntry(dir)
    return (
      normalizedDir.length > 0 &&
      (normalizedPath === normalizedDir || normalizedPath.startsWith(`${normalizedDir}/`))
    )
  })
}

function splitFrontmatter(markdown) {
  const normalized = markdown.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n")
  if (normalized === "---" || normalized.startsWith("---\n---")) {
    const rest = normalized.startsWith("---\n---\n") ? normalized.slice(8) : ""
    return { frontmatter: {}, body: rest }
  }

  const match = normalized.match(/^---\n([\s\S]*?)\n---(?:\n|$)/)
  if (!match) return { frontmatter: null, body: normalized }

  try {
    const parsed = parseYaml(match[1])
    const frontmatter =
      parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null
    return { frontmatter, body: normalized.slice(match[0].length) }
  } catch {
    return { frontmatter: null, body: normalized }
  }
}

function loadPfnPluginConfig(vaultDirectory) {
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

function rewriteLineProseSegments(line, rewriteSegment) {
  let result = ""
  let cursor = 0

  while (cursor < line.length) {
    const tickStart = line.indexOf("`", cursor)
    if (tickStart === -1) {
      result += rewriteSegment(line.slice(cursor))
      break
    }

    let tickEnd = tickStart
    while (tickEnd < line.length && line[tickEnd] === "`") tickEnd++
    const fenceLength = tickEnd - tickStart

    let searchFrom = tickEnd
    let closeStart = -1
    while (searchFrom < line.length) {
      const candidate = line.indexOf("`", searchFrom)
      if (candidate === -1) break
      let candidateEnd = candidate
      while (candidateEnd < line.length && line[candidateEnd] === "`") candidateEnd++
      if (candidateEnd - candidate === fenceLength) {
        closeStart = candidate
        searchFrom = candidateEnd
        break
      }
      searchFrom = candidateEnd
    }

    if (closeStart === -1) {
      result += rewriteSegment(line.slice(cursor))
      break
    }

    result += rewriteSegment(line.slice(cursor, tickStart))
    result += line.slice(tickStart, searchFrom)
    cursor = searchFrom
  }

  return result
}

function stripPlayerFacingPrefix(target, prefixPattern) {
  const leadingWs = target.match(/^\s*/)?.[0] ?? ""
  const trimmedStart = target.slice(leadingWs.length)
  if (/^(?:[a-z][a-z0-9+.-]+:|\/\/|#)/i.test(trimmedStart)) return target
  return leadingWs + trimmedStart.replace(prefixPattern, "")
}

function rewriteProseSegment(segment, prefixPattern) {
  let rewritten = segment.replace(/(!?\[\[)([^\]\r\n]+)(\]\])/g, (_match, open, inner, close) => {
    const pipeIdx = inner.indexOf("|")
    const target = pipeIdx === -1 ? inner : inner.slice(0, pipeIdx)
    const aliasPart = pipeIdx === -1 ? "" : inner.slice(pipeIdx)
    return `${open}${stripPlayerFacingPrefix(target, prefixPattern)}${aliasPart}${close}`
  })

  rewritten = rewritten.replace(
    /(!?\[[^\]]*\]\()(<[^>]+>|(?:[^()\r\n]|\([^()\r\n]*\))+)(\))/g,
    (_match, open, dest, close) => {
      if (dest.startsWith("<") && dest.endsWith(">")) {
        const inner = dest.slice(1, -1)
        return `${open}<${stripPlayerFacingPrefix(inner, prefixPattern)}>${close}`
      }
      const titleMatch = dest.match(/^(\s*)(.+?)(\s+(?:"[^"]*"|'[^']*')\s*)?$/)
      if (!titleMatch) return `${open}${dest}${close}`
      const [, leading = "", rawUrl, trailing = ""] = titleMatch
      return `${open}${leading}${stripPlayerFacingPrefix(rawUrl, prefixPattern)}${trailing}${close}`
    },
  )

  return rewritten
}

const FORBIDDEN_PATH_KEYS = new Set(["__proto__", "constructor", "prototype"])

function parsePropertyPath(rawPath) {
  if (typeof rawPath !== "string") return []
  const trimmed = rawPath.trim()
  if (!trimmed) return []

  const segments = []
  let i = 0
  while (i < trimmed.length) {
    if (trimmed[i] === ".") {
      i++
      continue
    }
    if (trimmed[i] === "[") {
      const closeIdx = trimmed.indexOf("]", i + 1)
      if (closeIdx === -1) return []
      let inner = trimmed.slice(i + 1, closeIdx).trim()
      if (
        (inner.startsWith("'") && inner.endsWith("'") && inner.length >= 2) ||
        (inner.startsWith('"') && inner.endsWith('"') && inner.length >= 2)
      ) {
        inner = inner.slice(1, -1)
      }
      if (!inner || FORBIDDEN_PATH_KEYS.has(inner)) return []
      segments.push(inner)
      i = closeIdx + 1
      continue
    }

    let end = i
    while (end < trimmed.length && trimmed[end] !== "." && trimmed[end] !== "[") {
      end++
    }
    const key = trimmed.slice(i, end).trim()
    if (!key || FORBIDDEN_PATH_KEYS.has(key)) return []
    segments.push(key)
    i = end
  }

  return segments
}

function getFrontmatterValue(frontmatter, rawPath) {
  if (!frontmatter || typeof frontmatter !== "object") return undefined
  if (typeof rawPath !== "string") return undefined
  const trimmed = rawPath.trim()
  if (!trimmed || FORBIDDEN_PATH_KEYS.has(trimmed)) return undefined

  if (Object.hasOwn(frontmatter, trimmed)) {
    return frontmatter[trimmed]
  }

  const segments = parsePropertyPath(trimmed)
  if (segments.length === 0) return undefined

  let current = frontmatter
  for (const segment of segments) {
    if (current === null || typeof current !== "object" || !Object.hasOwn(current, segment)) {
      return undefined
    }
    current = current[segment]
  }
  return current
}

function formatFrontmatterValue(value, { inTableRow = false } = {}) {
  let formatted
  if (value === null || value === undefined) {
    formatted = "—"
  } else if (value instanceof Date) {
    formatted = Number.isNaN(value.getTime()) ? "—" : value.toISOString().slice(0, 10)
  } else if (Array.isArray(value)) {
    const items = value
      .map((entry) => formatFrontmatterValue(entry, { inTableRow: false }))
      .filter((entry) => entry !== "—")
    formatted = items.length > 0 ? items.join(", ") : "—"
  } else if (typeof value === "number") {
    formatted = Number.isFinite(value) ? String(value) : "—"
  } else if (typeof value === "boolean") {
    formatted = String(value)
  } else if (typeof value === "string") {
    const cleaned = value.replace(/\r?\n+/g, " ").trim()
    formatted = cleaned.length > 0 ? cleaned : "—"
  } else {
    formatted = "—"
  }

  if (inTableRow) {
    return formatted.replace(/(?<!\\)\|/g, "\\|")
  }
  return formatted
}

function extractMetaBindTarget(innerInput) {
  if (typeof innerInput !== "string") return null
  let parenDepth = 0
  let bracketDepth = 0
  let braceDepth = 0
  let quote = null
  let lastColon = -1

  for (let i = 0; i < innerInput.length; i++) {
    const ch = innerInput[i]
    if (quote) {
      if (ch === "\\" && i + 1 < innerInput.length) {
        i++
        continue
      }
      if (ch === quote) quote = null
      continue
    }

    if (ch === "'" || ch === '"') {
      quote = ch
    } else if (ch === "(") {
      parenDepth++
    } else if (ch === ")") {
      if (parenDepth > 0) parenDepth--
    } else if (ch === "[") {
      bracketDepth++
    } else if (ch === "]") {
      if (bracketDepth > 0) bracketDepth--
    } else if (ch === "{") {
      braceDepth++
    } else if (ch === "}") {
      if (braceDepth > 0) braceDepth--
    } else if (ch === ":" && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      lastColon = i
    }
  }

  if (lastColon === -1) return null
  let target = innerInput.slice(lastColon + 1).trim()
  if (!target || target.startsWith("memory^")) return null
  if (target.startsWith("frontmatter^")) {
    target = target.slice("frontmatter^".length).trim()
  }
  if (!target || target.includes("#")) return null
  return target
}

export function resolveObsidianInlineExpressions(
  markdown,
  { sourceFrontmatter = null, fileName = "" } = {},
) {
  const { frontmatter: exportedFrontmatter } = splitFrontmatter(markdown)
  const fmMatch = markdown.match(/^(\uFEFF?---\r?\n(?:[\s\S]*?\r?\n)?---(?:\r?\n|$))/)
  const prefix = fmMatch ? fmMatch[1] : ""
  const body = markdown.slice(prefix.length)

  const lookupFrontmatter = (rawPath) => {
    const fromSource = getFrontmatterValue(sourceFrontmatter, rawPath)
    if (fromSource !== undefined) return fromSource
    return getFrontmatterValue(exportedFrontmatter, rawPath)
  }

  const parts = body.split(/(\r?\n)/)
  let activeFence = null
  let output = prefix

  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i]
    const eol = parts[i + 1] ?? ""

    if (activeFence) {
      const closePattern = new RegExp(
        `^(?:\\s*>)*\\s*${activeFence.char}{${activeFence.length},}\\s*$`,
      )
      if (closePattern.test(line)) {
        activeFence = null
      }
      output += line + eol
      continue
    }

    const openMatch = line.match(/^(?:\s*>)*\s*(`{3,}|~{3,})(.*)$/)
    if (openMatch) {
      const fence = openMatch[1]
      activeFence = {
        char: fence[0],
        length: fence.length,
      }
      output += line + eol
      continue
    }

    const inTableRow = /(?<!\\)\|/.test(line)
    const replacedLine = line.replace(/(?<!`)`([^`\n]+)`(?!`)/g, (fullMatch, inner) => {
      const expr = inner.trim()

      if (expr.startsWith("=")) {
        const dvExpr = expr.slice(1).trim()
        if (dvExpr === "this.file.name") {
          return formatFrontmatterValue(fileName, { inTableRow })
        }
        if (dvExpr === "this.file.title") {
          return formatFrontmatterValue(lookupFrontmatter("title") ?? fileName, { inTableRow })
        }
        if (dvExpr === "this.file.title") {
          return formatFrontmatterValue(lookupFrontmatter("title") ?? fileName, { inTableRow })
        }
        const dvMatch = dvExpr.match(/^this(?:\.(.+)|(\[.+\]))$/)
        if (dvMatch) {
          const rawPath = dvMatch[1] ?? dvMatch[2]
          return formatFrontmatterValue(lookupFrontmatter(rawPath), { inTableRow })
        }
        return fullMatch
      }

      const inputMatch = expr.match(/^INPUT\[([\s\S]+)\]$/)
      if (inputMatch) {
        const target = extractMetaBindTarget(inputMatch[1])
        if (!target) return fullMatch
        return formatFrontmatterValue(lookupFrontmatter(target), { inTableRow })
      }

      const viewMatch = expr.match(/^VIEW\[\{\s*([^}]+?)\s*\}\]$/)
      if (viewMatch) {
        return formatFrontmatterValue(lookupFrontmatter(viewMatch[1]), { inTableRow })
      }

      return fullMatch
    })

    output += replacedLine + eol
  }

  return output
}

export function resolveObsidianInlineFields(markdown, { frontmatter = null, noteName = "" } = {}) {
  return resolveObsidianInlineExpressions(markdown, {
    sourceFrontmatter: frontmatter,
    fileName: noteName,
  })
}

function loadSourceFrontmatter(exportedMarkdown, vaultDirectory) {
  const { frontmatter } = splitFrontmatter(exportedMarkdown)
  const rawSource = frontmatter?.["pfn-source"]
  if (typeof rawSource !== "string" || rawSource.trim().length === 0) {
    return { sourceFrontmatter: null, sourceFileName: null }
  }

  const sourceRel = rawSource
    .trim()
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/|\/)+/, "")
    .replace(/\/{2,}/g, "/")

  if (!sourceRel || hasDotSegment(sourceRel)) {
    return { sourceFrontmatter: null, sourceFileName: null }
  }

  const resolvedVault = resolve(vaultDirectory)
  const sourcePath = resolve(resolvedVault, ...sourceRel.split("/"))
  if (
    !isWithinDirectory(sourcePath, resolvedVault) ||
    !existsSync(sourcePath) ||
    !statSync(sourcePath).isFile()
  ) {
    return { sourceFrontmatter: null, sourceFileName: null }
  }

  const { frontmatter: sourceFrontmatter } = splitFrontmatter(readFileSync(sourcePath, "utf8"))
  const sourceFileName = posix.basename(sourceRel, ".md")
  return { sourceFrontmatter, sourceFileName }
}

function transformPlayerFacingMarkdown(
  rawMarkdown,
  { sourcePath, vaultDirectory, playerFacingDirName },
) {
  const { sourceFrontmatter, sourceFileName } = loadSourceFrontmatter(rawMarkdown, vaultDirectory)
  const fileName = sourceFileName ?? posix.basename(sourcePath.replaceAll("\\", "/"), ".md")
  const resolved = resolveObsidianInlineExpressions(rawMarkdown, {
    sourceFrontmatter,
    fileName,
  })
  return rewritePlayerFacingLinks(resolved, playerFacingDirName)
}

export function rewritePlayerFacingLinks(
  sourceMarkdown,
  playerFacingDirName = DEFAULT_PLAYER_FACING_DIR,
) {
  const normalizedDir = playerFacingDirName
    .trim()
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/|\/)+|\/+$/g, "")
  if (!normalizedDir) return sourceMarkdown

  const escapedDir = normalizedDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\//g, "[/\\\\]")
  const prefixPattern = new RegExp(`^(?:\\./|/)?${escapedDir}[/\\\\]`, "i")

  const parts = sourceMarkdown.split(/(\r?\n)/)
  let activeFence = null
  let output = ""

  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i]
    const eol = parts[i + 1] ?? ""

    if (activeFence) {
      const closePattern = new RegExp(`^\\s*${activeFence.char}{${activeFence.length},}\\s*$`)
      if (closePattern.test(line)) {
        activeFence = null
      }
      output += line + eol
      continue
    }

    const openMatch = line.match(/^\s*(`{3,}|~{3,})(.*)$/)
    if (openMatch) {
      const fence = openMatch[1]
      activeFence = {
        char: fence[0],
        length: fence.length,
      }
      output += line + eol
      continue
    }

    output += rewriteLineProseSegments(line, (segment) =>
      rewriteProseSegment(segment, prefixPattern),
    )
    output += eol
  }

  return output
}

function parseAllowedAssetDirs(raw) {
  if (!raw || !raw.trim()) return [...DEFAULT_ALLOWED_ASSET_DIRS]
  return raw
    .split(",")
    .map((entry) =>
      entry
        .trim()
        .replaceAll("\\", "/")
        .replace(/^(?:\.\/|\/)+|\/+$/g, ""),
    )
    .filter(Boolean)
}

function hasDotSegment(posixPath) {
  return posixPath
    .split("/")
    .some((segment) => segment.startsWith(".") && segment !== "." && segment !== "..")
}

export function isAllowedAssetFile(filePath) {
  const normalized = filePath.replaceAll("\\", "/")
  if (hasDotSegment(normalized)) return false
  const lower = normalized.toLowerCase()
  if (lower.endsWith(".markers.json")) return true
  return ALLOWED_ASSET_EXTENSIONS.has(posix.extname(lower))
}

export function normalizeReference(raw) {
  if (typeof raw !== "string") return null
  let ref = raw.trim()
  if (!ref) return null

  if (ref.startsWith("<")) {
    const closeIdx = ref.indexOf(">")
    ref = closeIdx !== -1 ? ref.slice(1, closeIdx).trim() : ref.slice(1).trim()
  } else {
    ref = ref.replace(/\s+(?:"[^"]*"|'[^']*')\s*$/, "").trim()
  }

  if (!ref) return null
  if (/^(?:[a-z][a-z0-9+.-]+:|\/\/|#)/i.test(ref)) return null

  ref = ref.split("#")[0].split("|")[0].trim()
  if (!ref) return null

  try {
    ref = decodeURIComponent(ref)
  } catch {
    // Preserve literal string when percent-encoding is malformed
  }

  ref = ref.replaceAll("\\", "/")
  ref = ref.replace(/^(?:\.\/|\/)+/, "")
  ref = ref.replace(/\/{2,}/g, "/")

  return ref || null
}

function parseMarkdownBlocks(sourceMarkdown) {
  const lines = sourceMarkdown.split(/\r?\n/)
  const markdownLines = []
  const zoommapBlocks = []
  let activeFence = null

  for (const line of lines) {
    if (activeFence) {
      const closePattern = new RegExp(`^\\s*${activeFence.char}{${activeFence.length},}\\s*$`)
      if (closePattern.test(line)) {
        if (activeFence.lang === "zoommap") {
          zoommapBlocks.push(activeFence.lines.join("\n"))
        }
        activeFence = null
      } else if (activeFence.lang === "zoommap") {
        activeFence.lines.push(line)
      }
      continue
    }

    const openMatch = line.match(/^\s*(`{3,}|~{3,})(.*)$/)
    if (openMatch) {
      const fence = openMatch[1]
      const info = openMatch[2].trim()
      const lang = info.split(/\s+/)[0]?.toLowerCase() ?? ""
      activeFence = {
        char: fence[0],
        length: fence.length,
        lang,
        lines: [],
      }
      continue
    }

    markdownLines.push(line)
  }

  if (activeFence?.lang === "zoommap") {
    zoommapBlocks.push(activeFence.lines.join("\n"))
  }

  return {
    strippedMarkdown: markdownLines.join("\n"),
    zoommapBlocks,
  }
}

export const GM_LAYER_PATTERN = /(?:^|[-_\s])gm(?:[-_\s]|$)/i

export function normalizeMapIconKey(key) {
  if (typeof key !== "string" || !key) return key
  if (/^pin[A-Z]/.test(key)) {
    return key.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase()
  }
  return key
}

export function isHiddenOrGmLayer(layer) {
  if (!layer || typeof layer !== "object") return false
  if (layer.visible === false) return true
  const id = String(layer.id ?? "")
  const name = String(layer.name ?? "")
  return GM_LAYER_PATTERN.test(id) || GM_LAYER_PATTERN.test(name)
}

export function sanitizeMarkerDataForPlayers(markerData) {
  if (!markerData || typeof markerData !== "object" || Array.isArray(markerData)) {
    return markerData
  }

  const sanitized = { ...markerData }
  delete sanitized.secondScreen

  const hiddenMarkerLayers = new Set()
  if (Array.isArray(markerData.layers)) {
    sanitized.layers = markerData.layers.filter((layer) => {
      if (isHiddenOrGmLayer(layer)) {
        if (layer?.id != null) hiddenMarkerLayers.add(String(layer.id))
        return false
      }
      return true
    })
  }

  if (Array.isArray(markerData.markers)) {
    sanitized.markers = markerData.markers
      .filter((marker) => {
        if (!marker || typeof marker !== "object") return false
        const layerId = String(marker.layer ?? "")
        return !hiddenMarkerLayers.has(layerId) && !GM_LAYER_PATTERN.test(layerId)
      })
      .map((marker) =>
        typeof marker.iconKey === "string"
          ? { ...marker, iconKey: normalizeMapIconKey(marker.iconKey) }
          : marker,
      )
  }

  if (markerData.pinSizeOverrides && typeof markerData.pinSizeOverrides === "object") {
    const normalizedOverrides = {}
    for (const [key, value] of Object.entries(markerData.pinSizeOverrides)) {
      normalizedOverrides[normalizeMapIconKey(key)] = value
    }
    sanitized.pinSizeOverrides = normalizedOverrides
  }

  const hiddenDrawLayers = new Set()
  if (Array.isArray(markerData.drawLayers)) {
    sanitized.drawLayers = markerData.drawLayers.filter((layer) => {
      if (isHiddenOrGmLayer(layer)) {
        if (layer?.id != null) hiddenDrawLayers.add(String(layer.id))
        return false
      }
      return true
    })
  }

  if (Array.isArray(markerData.drawings)) {
    sanitized.drawings = markerData.drawings.filter((drawing) => {
      if (!drawing || typeof drawing !== "object") return false
      if (drawing.visible === false) return false
      const layerId = String(drawing.layerId ?? "")
      return !hiddenDrawLayers.has(layerId) && !GM_LAYER_PATTERN.test(layerId)
    })
  }

  for (const key of ["textLayers", "grids", "overlays"]) {
    if (Array.isArray(markerData[key])) {
      sanitized[key] = markerData[key].filter((entry) => !isHiddenOrGmLayer(entry))
    }
  }

  return sanitized
}

function extractMarkerDataAssetRefs(data) {
  const refs = []
  if (!data || typeof data !== "object") return refs

  if (Array.isArray(data.bases)) {
    for (const base of data.bases) {
      const path = typeof base === "string" ? base : base?.path
      const normalized = normalizeReference(path)
      if (normalized) refs.push(normalized)
    }
  }

  if (Array.isArray(data.overlays)) {
    for (const overlay of data.overlays) {
      const path = typeof overlay === "string" ? overlay : overlay?.path
      const normalized = normalizeReference(path)
      if (normalized) refs.push(normalized)
    }
  }

  if (Array.isArray(data.markers)) {
    for (const marker of data.markers) {
      const normalized = normalizeReference(marker?.stickerPath)
      if (normalized) refs.push(normalized)
    }
  }

  return refs
}

function extractInlineZoommapData(sourceMarkdown, mapId) {
  if (!mapId) return []
  const header = `ZOOMMAP-DATA id=${mapId}`
  const footer = "/ZOOMMAP-DATA"
  const headerIdx = sourceMarkdown.indexOf(header)
  if (headerIdx < 0) return []
  const lineEnd = sourceMarkdown.indexOf("\n", headerIdx)
  if (lineEnd < 0) return []
  const footerIdx = sourceMarkdown.indexOf(footer, lineEnd + 1)
  if (footerIdx < 0) return []
  const rawJson = sourceMarkdown.slice(lineEnd + 1, footerIdx).trim()
  if (!rawJson) return []

  try {
    return extractMarkerDataAssetRefs(JSON.parse(rawJson))
  } catch {
    return []
  }
}

export function extractAssetReferences(sourceMarkdown) {
  const assetRefs = new Set()
  const markerRefs = new Set()

  const addRef = (raw, forceMarker = false) => {
    const normalized = normalizeReference(raw)
    if (!normalized) return
    if (forceMarker || normalized.toLowerCase().endsWith(".markers.json")) {
      markerRefs.add(normalized)
    } else {
      assetRefs.add(normalized)
    }
  }

  const { strippedMarkdown, zoommapBlocks } = parseMarkdownBlocks(sourceMarkdown)
  const cleanMarkdown = strippedMarkdown.replace(/`[^`\n]+`/g, "")

  for (const match of cleanMarkdown.matchAll(/!?\[\[([^\]]+)\]\]/g)) {
    const normalized = normalizeReference(match[1])
    if (!normalized) continue
    // Only treat wikilinks as asset references when they point to an allowed asset type;
    // note links like [[GM Secret]], [[GM Secret.md]], or [[Session 1.5.md]] must stay note links.
    if (isAllowedAssetFile(normalized)) {
      addRef(normalized)
    }
  }

  for (const match of cleanMarkdown.matchAll(
    /!\[[^\]]*\]\((<[^>]+>|(?:[^()\n]|\([^()\n]*\))+)\)/g,
  )) {
    addRef(match[1])
  }

  for (const block of zoommapBlocks) {
    let parsed
    try {
      parsed = parseYaml(block)
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== "object") continue

    let primaryImage = null
    if (Array.isArray(parsed.imageBases)) {
      for (const base of parsed.imageBases) {
        const path = typeof base === "string" ? base : base?.path
        const normalized = normalizeReference(path)
        if (normalized) {
          if (!primaryImage) primaryImage = normalized
          assetRefs.add(normalized)
        }
      }
    }

    if (typeof parsed.image === "string") {
      const normalized = normalizeReference(parsed.image)
      if (normalized) {
        if (!primaryImage) primaryImage = normalized
        assetRefs.add(normalized)
      }
    }

    if (Array.isArray(parsed.imageOverlays)) {
      for (const overlay of parsed.imageOverlays) {
        const path = typeof overlay === "string" ? overlay : overlay?.path
        addRef(path)
      }
    }

    if (parsed.storage === "note") {
      if (typeof parsed.id === "string") {
        for (const ref of extractInlineZoommapData(sourceMarkdown, parsed.id)) {
          assetRefs.add(ref)
        }
      }
    } else if (typeof parsed.markers === "string") {
      addRef(parsed.markers, true)
    } else if (primaryImage) {
      addRef(`${primaryImage}.markers.json`, true)
    }
  }

  return {
    assetRefs: [...assetRefs],
    markerRefs: [...markerRefs],
  }
}

function walkFiles(directory, { skipDotDirectories = true } = {}) {
  if (!existsSync(directory)) return []

  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (skipDotDirectories && entry.name.startsWith(".")) return []
    const entryPath = join(directory, entry.name)
    if (entry.isDirectory()) return walkFiles(entryPath, { skipDotDirectories })
    return entry.isFile() ? [entryPath] : []
  })
}

function isWithinDirectory(targetPath, directoryPath) {
  const rel = relative(resolve(directoryPath), resolve(targetPath))
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))
}

function buildShortestPathIndex(directories) {
  const exactIndex = new Map()
  const lowerIndex = new Map()

  for (const directory of directories) {
    for (const filePath of walkFiles(directory)) {
      if (!isAllowedAssetFile(filePath)) continue
      const fileName = posix.basename(filePath.replaceAll("\\", "/"))
      if (!exactIndex.has(fileName)) exactIndex.set(fileName, filePath)
      const lower = fileName.toLowerCase()
      if (!lowerIndex.has(lower)) lowerIndex.set(lower, filePath)
    }
  }

  return { exactIndex, lowerIndex }
}

function resolveAssetPath(reference, sourceFile, context) {
  const { vaultDirectory, playerFacingDirectory, allowedAssetDirPaths, shortestPathIndex } = context
  const normalized = normalizeReference(reference)
  if (!normalized) return { status: "missing", reference }

  if (hasDotSegment(normalized) || !isAllowedAssetFile(normalized)) {
    return { status: "disallowed", reference: normalized }
  }

  const parts = normalized.split("/")
  const explicitCandidates = [
    resolve(dirname(sourceFile), ...parts),
    resolve(playerFacingDirectory, ...parts),
    resolve(vaultDirectory, ...parts),
  ]

  const isAllowedPath = (absPath) => {
    if (!isWithinDirectory(absPath, vaultDirectory)) return false
    const relFromVault = relative(vaultDirectory, absPath).replaceAll("\\", "/")
    if (hasDotSegment(relFromVault)) return false
    if (!isAllowedAssetFile(absPath)) return false
    return (
      isWithinDirectory(absPath, playerFacingDirectory) ||
      allowedAssetDirPaths.some((dir) => isWithinDirectory(absPath, dir))
    )
  }

  for (const candidate of explicitCandidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return isAllowedPath(candidate)
        ? { status: "ok", path: candidate }
        : { status: "disallowed", reference: normalized }
    }
  }

  // Shortest-path resolution only applies to bare filenames within allowed directories
  if (!normalized.includes("/")) {
    const match =
      shortestPathIndex.exactIndex.get(normalized) ??
      shortestPathIndex.lowerIndex.get(normalized.toLowerCase())
    if (match) return { status: "ok", path: match }
  }

  // Flag explicit paths that traverse outside allowed vault directories even if missing
  if (explicitCandidates.some((candidate) => !isAllowedPath(candidate))) {
    return { status: "disallowed", reference: normalized }
  }

  return { status: "missing", reference: normalized }
}

function pruneEmptyDirectories(directory, rootDirectory) {
  if (!existsSync(directory)) return
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    pruneEmptyDirectories(join(directory, entry.name), rootDirectory)
  }
  if (resolve(directory) !== resolve(rootDirectory) && readdirSync(directory).length === 0) {
    rmdirSync(directory)
  }
}

export function readVaultGitTimestamps(vaultDirectory, playerFacingDirName) {
  const commitTimes = new Map()
  const dirtyPaths = new Set()

  const inside = spawnSync("git", ["-C", vaultDirectory, "rev-parse", "--is-inside-work-tree"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  })
  if (inside.status !== 0 || inside.stdout.trim() !== "true") {
    return { commitTimes, dirtyPaths }
  }

  const statusResult = spawnSync(
    "git",
    ["-C", vaultDirectory, "status", "--porcelain", "-uall", "-z", "--", playerFacingDirName],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  )
  if (statusResult.status === 0 && statusResult.stdout) {
    const tokens = statusResult.stdout.split("\0")
    for (let i = 0; i < tokens.length; i++) {
      const entry = tokens[i]
      if (!entry || entry.length < 4) continue
      const xy = entry.slice(0, 2)
      const filePath = entry.slice(3).replaceAll("\\", "/")
      if (filePath) dirtyPaths.add(filePath)
      if (xy.includes("R") || xy.includes("C")) {
        const oldPath = tokens[++i]?.replaceAll("\\", "/")
        if (oldPath) dirtyPaths.add(oldPath)
      }
    }
  }

  const logResult = spawnSync(
    "git",
    [
      "-c",
      "core.quotepath=false",
      "-C",
      vaultDirectory,
      "log",
      "--format=__COMMIT__%ct",
      "--name-only",
      "-z",
      "--",
      playerFacingDirName,
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  )
  if (logResult.status === 0 && logResult.stdout) {
    let currentTimeMs
    for (const token of logResult.stdout.split("\0")) {
      if (!token) continue
      for (const rawLine of token.split(/\r?\n/)) {
        const line = rawLine.trim()
        if (!line) continue
        if (line.startsWith("__COMMIT__")) {
          const seconds = Number(line.slice("__COMMIT__".length))
          currentTimeMs = Number.isFinite(seconds) ? seconds * 1000 : undefined
        } else if (currentTimeMs !== undefined) {
          const filePath = line.replaceAll("\\", "/")
          if (!commitTimes.has(filePath)) {
            commitTimes.set(filePath, currentTimeMs)
          }
        }
      }
    }
  }

  return { commitTimes, dirtyPaths }
}

export function syncVault({
  vaultDirectory,
  contentDirectory = process.env.TIMESCAPE_CONTENT_DIR
    ? resolve(process.env.TIMESCAPE_CONTENT_DIR)
    : join(siteDirectory, "content"),
  playerFacingDirName = DEFAULT_PLAYER_FACING_DIR,
  allowedAssetDirs = parseAllowedAssetDirs(process.env.TIMESCAPE_ASSET_DIRS),
  ignoredPlayerFacingDirs = DEFAULT_IGNORED_PLAYER_FACING_DIRS,
  fallbackIndexPath = join(siteDirectory, "overrides", "index.md"),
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

  const playerFacingFiles = walkFiles(playerFacingDirectory).filter((sourceFile) => {
    const relPosix = relative(playerFacingDirectory, sourceFile).replaceAll("\\", "/")
    return !isInIgnoredDir(relPosix, ignoredPlayerFacingDirs)
  })

  const desiredFiles = new Map()
  for (const sourceFile of playerFacingFiles) {
    const relPosix = relative(playerFacingDirectory, sourceFile).replaceAll("\\", "/")
    desiredFiles.set(relPosix, sourceFile)
  }

  if (!desiredFiles.has("index.md") && fallbackIndexPath && existsSync(fallbackIndexPath)) {
    desiredFiles.set("index.md", resolve(fallbackIndexPath))
  }

  const shortestPathIndex = buildShortestPathIndex([playerFacingDirectory, ...allowedAssetDirPaths])
  const context = {
    vaultDirectory: resolvedVault,
    playerFacingDirectory,
    allowedAssetDirPaths,
    shortestPathIndex,
  }

  const markdownFiles = playerFacingFiles.filter(
    (file) => posix.extname(file.toLowerCase()) === ".md",
  )

  const requiredAssets = new Set()
  const resolvedMarkers = new Map()
  const missingReferences = new Set()
  const disallowedReferences = new Set()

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

  const renderedMarkdownCache = new Map()
  const getRenderedMarkdown = (sourcePath) => {
    if (renderedMarkdownCache.has(sourcePath)) {
      return renderedMarkdownCache.get(sourcePath)
    }
    const rendered = transformPlayerFacingMarkdown(readFileSync(sourcePath, "utf8"), {
      sourcePath,
      vaultDirectory: resolvedVault,
      playerFacingDirName,
    })
    renderedMarkdownCache.set(sourcePath, rendered)
    return rendered
  }

  for (const markdownFile of markdownFiles) {
    const sourceMarkdown = getRenderedMarkdown(markdownFile)
    const { assetRefs, markerRefs } = extractAssetReferences(sourceMarkdown)

    for (const ref of assetRefs) {
      recordResolution(resolveAssetPath(ref, markdownFile, context), false)
    }

    for (const ref of markerRefs) {
      recordResolution(resolveAssetPath(ref, markdownFile, context), true)
    }
  }

  const sanitizedMarkerBytes = new Map()
  for (const markerFile of resolvedMarkers.keys()) {
    try {
      const parsedMarkerData = JSON.parse(readFileSync(markerFile, "utf8"))
      const sanitizedMarkerData = sanitizeMarkerDataForPlayers(parsedMarkerData)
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

  const { commitTimes, dirtyPaths } = readVaultGitTimestamps(resolvedVault, playerFacingDirName)

  mkdirSync(resolvedContent, { recursive: true })

  for (const [relPosix, sourcePath] of desiredFiles) {
    const destPath = join(resolvedContent, ...relPosix.split("/"))
    const isMarkdown = posix.extname(relPosix.toLowerCase()) === ".md"
    const sourceBytes = isMarkdown
      ? Buffer.from(getRenderedMarkdown(sourcePath), "utf8")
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
