import { existsSync, statSync } from "node:fs"
import { dirname, posix, relative, resolve } from "node:path"
import { parse as parseYaml } from "yaml"
import { extractInlineZoommapData } from "./maps.mjs"
import { hasDotSegment, isWithinDirectory, normalizeReference, walkFiles } from "./utils.mjs"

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

/**
 * Return true when `filePath` is an allowed non-dot asset or Zoom Map marker sidecar.
 */
export function isAllowedAssetFile(filePath) {
  const normalized = filePath.replaceAll("\\", "/")
  if (hasDotSegment(normalized)) return false
  const lower = normalized.toLowerCase()
  if (lower.endsWith(".markers.json")) return true
  return ALLOWED_ASSET_EXTENSIONS.has(posix.extname(lower))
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

/**
 * Collect referenced image, media, and marker sidecar paths from Markdown embeds and `zoommap`
 * code fences.
 */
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

/**
 * Build a shortest-path filename index across allowed player-facing and asset directories.
 */
export function buildShortestPathIndex(directories) {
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

/**
 * Resolve an asset reference within allowed vault boundaries, returning
 * `{ status: "ok", path }`, `{ status: "disallowed", reference }`, or `{ status: "missing", reference }`.
 */
export function resolveAssetPath(reference, sourceFile, context) {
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
