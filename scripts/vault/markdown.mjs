import { existsSync, readFileSync, statSync } from "node:fs"
import { posix, resolve } from "node:path"
import {
  DEFAULT_PLAYER_FACING_DIR,
  hasDotSegment,
  isInIgnoredDir,
  isWithinDirectory,
  splitFrontmatter,
} from "./utils.mjs"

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

function buildPlayerFacingPrefixPattern(playerFacingDirName) {
  if (typeof playerFacingDirName !== "string") return null
  const normalizedDir = playerFacingDirName
    .trim()
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/|\/)+|\/+$/g, "")
  if (!normalizedDir) return null
  const escapedDir = normalizedDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\//g, "[/\\\\]")
  return new RegExp(`^(?:\\./|/)?${escapedDir}[/\\\\]`, "i")
}

function normalizeRemapRelPath(rawPath) {
  return String(rawPath ?? "")
    .trim()
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/|\/)+/, "")
    .replace(/\/{2,}/g, "/")
}

function buildPathRemapIndex(pathRemap) {
  const index = new Map()
  if (!pathRemap) return index

  const entries =
    pathRemap instanceof Map
      ? pathRemap.entries()
      : typeof pathRemap === "object"
        ? Object.entries(pathRemap)
        : []

  for (const [oldRelPosix, newRelPosix] of entries) {
    const oldNorm = normalizeRemapRelPath(oldRelPosix)
    const newNorm = normalizeRemapRelPath(newRelPosix)
    if (!oldNorm || !newNorm) continue

    const target = {
      withExt: /\.md$/i.test(newNorm) ? newNorm : `${newNorm}.md`,
      withoutExt: newNorm.replace(/\.md$/i, ""),
    }
    index.set(oldNorm.toLowerCase(), target)
    index.set(oldNorm.replace(/\.md$/i, "").toLowerCase(), target)
  }

  return index
}

function encodeMarkdownLinkPath(posixPath) {
  return encodeURI(posixPath).replace(/\(/g, "%28").replace(/\)/g, "%29")
}

function rewriteLinkTarget(
  target,
  prefixPattern,
  remapIndex,
  {
    isMarkdownLink = false,
    isAngleBracketed = false,
    sourceRelPosix = null,
    destRelPosix = null,
  } = {},
) {
  const leadingWs = target.match(/^\s*/)?.[0] ?? ""
  const trimmedStart = target.slice(leadingWs.length)
  const trailingWs = trimmedStart.match(/\s*$/)?.[0] ?? ""
  const trimmed = trimmedStart.slice(0, trimmedStart.length - trailingWs.length)
  if (!trimmed || /^(?:[a-z][a-z0-9+.-]+:|\/\/|#)/i.test(trimmed)) return target

  const stripped = prefixPattern ? trimmed.replace(prefixPattern, "") : trimmed
  if (!remapIndex || remapIndex.size === 0) {
    return leadingWs + stripped + trailingWs
  }

  const suffixMatch = stripped.match(isMarkdownLink ? /[?#]/ : /#/)
  const splitIdx = suffixMatch ? suffixMatch.index : -1
  const rawPathPart = splitIdx === -1 ? stripped : stripped.slice(0, splitIdx)
  const suffix = splitIdx === -1 ? "" : stripped.slice(splitIdx)
  if (!rawPathPart) {
    return leadingWs + stripped + trailingWs
  }

  let decodedPathPart = rawPathPart
  if (isMarkdownLink) {
    try {
      decodedPathPart = decodeURIComponent(rawPathPart)
    } catch {
      decodedPathPart = rawPathPart
    }
  }

  const slashNormalized = decodedPathPart.replaceAll("\\", "/")
  const hadLeadingSlash = /^\/(?!\/)/.test(slashNormalized)
  const isRelative = slashNormalized.startsWith("./") || slashNormalized.startsWith("../")

  let lookupPath
  let matchedViaRelative = false
  if (isMarkdownLink && isRelative && sourceRelPosix) {
    const baseDir = posix.dirname(sourceRelPosix.replaceAll("\\", "/"))
    const joined = posix.normalize(
      baseDir === "." ? slashNormalized : `${baseDir}/${slashNormalized}`,
    )
    if (!joined.startsWith("../") && joined !== "..") {
      lookupPath = joined.replace(/^\/+/, "")
      matchedViaRelative = true
    } else {
      lookupPath = slashNormalized.replace(/^(?:\.\/|\/)+/, "").replace(/\/{2,}/g, "/")
    }
  } else {
    lookupPath = slashNormalized.replace(/^(?:\.\/|\/)+/, "").replace(/\/{2,}/g, "/")
  }

  const entry = remapIndex.get(lookupPath.toLowerCase())
  if (!entry) {
    return leadingWs + stripped + trailingWs
  }

  let remappedPath = /\.md$/i.test(lookupPath) ? entry.withExt : entry.withoutExt
  if (matchedViaRelative && destRelPosix) {
    const destDir = posix.dirname(destRelPosix.replaceAll("\\", "/"))
    const relPath = posix.relative(destDir, remappedPath)
    remappedPath = relPath.startsWith("./") || relPath.startsWith("../") ? relPath : `./${relPath}`
  } else if (hadLeadingSlash && !(prefixPattern && prefixPattern.test(trimmed))) {
    remappedPath = `/${remappedPath}`
  }

  if (isMarkdownLink && !isAngleBracketed) {
    remappedPath = encodeMarkdownLinkPath(remappedPath)
  }

  return leadingWs + remappedPath + suffix + trailingWs
}

function rewriteProseSegment(segment, prefixPattern, remapIndex, linkContext) {
  let rewritten = segment.replace(/(!?\[\[)([^\]\r\n]+)(\]\])/g, (_match, open, inner, close) => {
    const pipeIdx = inner.indexOf("|")
    const splitIdx = pipeIdx > 0 && inner[pipeIdx - 1] === "\\" ? pipeIdx - 1 : pipeIdx
    const target = splitIdx === -1 ? inner : inner.slice(0, splitIdx)
    const aliasPart = splitIdx === -1 ? "" : inner.slice(splitIdx)
    return `${open}${rewriteLinkTarget(target, prefixPattern, remapIndex)}${aliasPart}${close}`
  })

  rewritten = rewritten.replace(
    /(!?\[[^\]]*\]\()(<[^>]+>|(?:[^()\r\n]|\([^()\r\n]*\))+)(\))/g,
    (_match, open, dest, close) => {
      if (dest.startsWith("<") && dest.endsWith(">")) {
        const inner = dest.slice(1, -1)
        return `${open}<${rewriteLinkTarget(inner, prefixPattern, remapIndex, {
          ...linkContext,
          isMarkdownLink: true,
          isAngleBracketed: true,
        })}>${close}`
      }
      const titleMatch = dest.match(/^(\s*)(.+?)(\s+(?:"[^"]*"|'[^']*')\s*)?$/)
      if (!titleMatch) return `${open}${dest}${close}`
      const [, leading = "", rawUrl, trailing = ""] = titleMatch
      return `${open}${leading}${rewriteLinkTarget(rawUrl, prefixPattern, remapIndex, {
        ...linkContext,
        isMarkdownLink: true,
        isAngleBracketed: false,
      })}${trailing}${close}`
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

/**
 * Resolve inline Obsidian Dataview (`=this.*`) and Meta Bind (`INPUT[...]` / `VIEW[...]`)
 * expressions in the Markdown body using `frontmatter` and `noteName`, leaving YAML
 * frontmatter and fenced code blocks untouched.
 */
export function resolveObsidianInlineFields(markdown, { frontmatter = null, noteName = "" } = {}) {
  const { frontmatter: exportedFrontmatter } = splitFrontmatter(markdown)
  const fmMatch = markdown.match(/^(\uFEFF?---\r?\n(?:[\s\S]*?\r?\n)?---(?:\r?\n|$))/)
  const prefix = fmMatch ? fmMatch[1] : ""
  const body = markdown.slice(prefix.length)

  const lookupFrontmatter = (rawPath) => {
    const fromSource = getFrontmatterValue(frontmatter, rawPath)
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
          return formatFrontmatterValue(noteName, { inTableRow })
        }
        if (dvExpr === "this.file.title") {
          return formatFrontmatterValue(lookupFrontmatter("title") ?? noteName, { inTableRow })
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

function resolveSafeSourcePath(exportedMarkdown, vaultDirectory) {
  const { frontmatter } = splitFrontmatter(exportedMarkdown)
  const rawSource = frontmatter?.["pfn-source"]
  if (typeof rawSource !== "string" || rawSource.trim().length === 0) {
    return null
  }

  const sourceRel = rawSource
    .trim()
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/|\/)+/, "")
    .replace(/\/{2,}/g, "/")

  if (!sourceRel || hasDotSegment(sourceRel)) {
    return null
  }

  const resolvedVault = resolve(vaultDirectory)
  const sourcePath = resolve(resolvedVault, ...sourceRel.split("/"))
  if (
    !isWithinDirectory(sourcePath, resolvedVault) ||
    !existsSync(sourcePath) ||
    !statSync(sourcePath).isFile()
  ) {
    return null
  }

  return { sourceRel, sourcePath }
}

/**
 * Read only the YAML frontmatter, canonical vault path, and note basename from the `pfn-source`
 * note referenced by an exported Markdown file (never reading GM body content).
 */
export function loadSourceFrontmatter(exportedMarkdown, vaultDirectory) {
  const resolved = resolveSafeSourcePath(exportedMarkdown, vaultDirectory)
  if (!resolved) {
    return { sourceFrontmatter: null, sourceFileName: null, sourceRelPath: null }
  }

  const { sourceRel, sourcePath } = resolved
  const { frontmatter: sourceFrontmatter } = splitFrontmatter(readFileSync(sourcePath, "utf8"))
  const sourceFileName = posix.basename(sourceRel, ".md")
  return { sourceFrontmatter, sourceFileName, sourceRelPath: sourceRel }
}

/**
 * Resolve the canonical published path for an exported Markdown file using its `pfn-source`
 * path when valid (so Obsidian renames propagate to web URLs/titles automatically).
 * Returns `null` when the source note moved into an ignored directory.
 */
export function resolvePublishedRelPath(
  rawMarkdown,
  fallbackRelPosix,
  { vaultDirectory, ignoredDirs = [] } = {},
) {
  const resolved = vaultDirectory ? resolveSafeSourcePath(rawMarkdown, vaultDirectory) : null
  if (resolved && resolved.sourceRel.toLowerCase().endsWith(".md")) {
    if (isInIgnoredDir(resolved.sourceRel, ignoredDirs)) {
      return null
    }
    return resolved.sourceRel
  }
  return fallbackRelPosix
}

/**
 * Rewrite a single player-facing link target (such as a Zoom Map marker link) by stripping any
 * `z_player_facing/` prefix and remapping stale exported paths via `pathRemap`.
 */
export function remapPublishedLink(
  rawLink,
  { playerFacingDirName = DEFAULT_PLAYER_FACING_DIR, pathRemap = null } = {},
) {
  if (typeof rawLink !== "string" || !rawLink.trim()) return rawLink
  const prefixPattern = buildPlayerFacingPrefixPattern(playerFacingDirName)
  const remapIndex = buildPathRemapIndex(pathRemap)
  if (!prefixPattern && remapIndex.size === 0) return rawLink

  const leadingWs = rawLink.match(/^\s*/)?.[0] ?? ""
  const trimmedStart = rawLink.slice(leadingWs.length)
  const trailingWs = trimmedStart.match(/\s*$/)?.[0] ?? ""
  const trimmed = trimmedStart.slice(0, trimmedStart.length - trailingWs.length)

  if (trimmed.startsWith("[[") && trimmed.endsWith("]]")) {
    const inner = trimmed.slice(2, -2)
    const pipeIdx = inner.indexOf("|")
    const splitIdx = pipeIdx > 0 && inner[pipeIdx - 1] === "\\" ? pipeIdx - 1 : pipeIdx
    const target = splitIdx === -1 ? inner : inner.slice(0, splitIdx)
    const aliasPart = splitIdx === -1 ? "" : inner.slice(splitIdx)
    return `${leadingWs}[[${rewriteLinkTarget(target, prefixPattern, remapIndex)}${aliasPart}]]${trailingWs}`
  }

  return rewriteLinkTarget(rawLink, prefixPattern, remapIndex)
}

/**
 * Strip `z_player_facing/` prefixes from wikilinks and Markdown links in prose,
 * and remap stale exported paths to canonical published paths when `pathRemap` is provided.
 */
export function rewritePlayerFacingLinks(
  sourceMarkdown,
  playerFacingDirName = DEFAULT_PLAYER_FACING_DIR,
  { pathRemap = null, sourceRelPosix = null, destRelPosix = null } = {},
) {
  const prefixPattern = buildPlayerFacingPrefixPattern(playerFacingDirName)
  const remapIndex = buildPathRemapIndex(pathRemap)
  if (!prefixPattern && remapIndex.size === 0) return sourceMarkdown
  const linkContext = { sourceRelPosix, destRelPosix }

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
      rewriteProseSegment(segment, prefixPattern, remapIndex, linkContext),
    )
    output += eol
  }

  return output
}

/**
 * Apply the full player-facing Markdown transformation pipeline:
 * resolve Obsidian inline fields from `pfn-source` frontmatter, then strip PFN link prefixes
 * and remap renamed/moved link targets.
 */
export function transformPlayerFacingMarkdown(
  rawMarkdown,
  {
    sourcePath,
    vaultDirectory,
    playerFacingDirName,
    pathRemap = null,
    sourceRelPosix = null,
    destRelPosix = null,
  },
) {
  const { sourceFrontmatter, sourceFileName } = loadSourceFrontmatter(rawMarkdown, vaultDirectory)
  const noteName = sourceFileName ?? posix.basename(sourcePath.replaceAll("\\", "/"), ".md")
  const resolved = resolveObsidianInlineFields(rawMarkdown, {
    frontmatter: sourceFrontmatter,
    noteName,
  })
  return rewritePlayerFacingLinks(resolved, playerFacingDirName, {
    pathRemap,
    sourceRelPosix,
    destRelPosix,
  })
}

const DATED_JOURNAL_RE = /^(\d{4}-\d{2}-\d{2})$/
const LATEST_SESSION_TOKEN_RE = /\{\{LATEST_SESSION:([^}\n]+)\}\}/g

/**
 * List all non-index Markdown notes directly inside `folderPrefix` from content-relative POSIX paths.
 */
export function findFolderNotes(relPosixPaths, folderPrefix) {
  const normalizedPrefix = folderPrefix.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "")
  const prefixWithSlash = normalizedPrefix ? `${normalizedPrefix}/` : ""

  const notes = []
  for (const rawPath of relPosixPaths) {
    const relPosix = rawPath.replaceAll("\\", "/")
    if (!relPosix.startsWith(prefixWithSlash)) continue
    const rest = relPosix.slice(prefixWithSlash.length)
    if (!rest || rest.includes("/") || !rest.toLowerCase().endsWith(".md")) continue
    const baseName = rest.slice(0, -3)
    if (baseName.toLowerCase() === "index") continue
    notes.push({ relPosix, baseName, noExt: relPosix.slice(0, -3) })
  }

  notes.sort((a, b) => a.baseName.localeCompare(b.baseName))
  return notes
}

/**
 * Find the most recent Markdown journal inside `folderPrefix` from a list of content-relative
 * POSIX paths. Prefers `YYYY-MM-DD.md` filenames (newest date first), falling back to the last
 * non-index Markdown file in descending lexicographical order.
 */
export function findLatestSessionJournal(relPosixPaths, folderPrefix) {
  const candidates = findFolderNotes(relPosixPaths, folderPrefix)
  if (candidates.length === 0) return null

  const dated = candidates.filter((entry) => DATED_JOURNAL_RE.test(entry.baseName))
  const pool = dated.length > 0 ? dated : candidates
  pool.sort((a, b) => b.baseName.localeCompare(a.baseName))
  return pool[0]
}

/**
 * Replace `{{LATEST_SESSION:<folder>}}` tokens with a wikilink to the newest journal in `<folder>`.
 */
export function resolveLatestSessionTokens(markdown, relPosixPaths) {
  if (!markdown.includes("{{LATEST_SESSION:")) return markdown
  return markdown.replace(LATEST_SESSION_TOKEN_RE, (_match, rawFolder) => {
    const folder = rawFolder.trim()
    const latest = findLatestSessionJournal(relPosixPaths, folder)
    if (!latest) return "*(No session journals published yet)*"
    return `[[${latest.noExt}|${latest.baseName}]]`
  })
}
