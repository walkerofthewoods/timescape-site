import { existsSync, readdirSync, rmdirSync } from "node:fs"
import { isAbsolute, join, relative, resolve } from "node:path"
import { parse as parseYaml } from "yaml"

export const DEFAULT_PLAYER_FACING_DIR = "z_player_facing"
export const DEFAULT_ALLOWED_ASSET_DIRS = ["z_Assets"]
export const DEFAULT_IGNORED_PLAYER_FACING_DIRS = ["z_Templates"]

/**
 * Normalize a relative folder entry for case-insensitive prefix matching.
 */
export function normalizeFolderEntry(folder) {
  return String(folder ?? "")
    .trim()
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/|\/)+|\/+$/g, "")
    .toLowerCase()
}

/**
 * Return true when `relPosixPath` resides in any of `ignoredDirs`.
 */
export function isInIgnoredDir(relPosixPath, ignoredDirs) {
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

/**
 * Check whether any path segment starts with a dot (e.g. `.obsidian`, `.git`),
 * ignoring plain `.` and `..` traversal segments.
 */
export function hasDotSegment(posixPath) {
  return posixPath
    .split("/")
    .some((segment) => segment.startsWith(".") && segment !== "." && segment !== "..")
}

/**
 * Return true when `targetPath` resolves inside `directoryPath`.
 */
export function isWithinDirectory(targetPath, directoryPath) {
  const rel = relative(resolve(directoryPath), resolve(targetPath))
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))
}

/**
 * Recursively collect all files beneath `directory`.
 */
export function walkFiles(directory, { skipDotDirectories = true } = {}) {
  if (!existsSync(directory)) return []

  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (skipDotDirectories && entry.name.startsWith(".")) return []
    const entryPath = join(directory, entry.name)
    if (entry.isDirectory()) return walkFiles(entryPath, { skipDotDirectories })
    return entry.isFile() ? [entryPath] : []
  })
}

/**
 * Remove empty subdirectories under `rootDirectory` without deleting `rootDirectory` itself.
 */
export function pruneEmptyDirectories(directory, rootDirectory) {
  if (!existsSync(directory)) return
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    pruneEmptyDirectories(join(directory, entry.name), rootDirectory)
  }
  if (resolve(directory) !== resolve(rootDirectory) && readdirSync(directory).length === 0) {
    rmdirSync(directory)
  }
}

/**
 * Parse leading YAML frontmatter from Markdown and return `{ frontmatter, body }`.
 */
export function splitFrontmatter(markdown) {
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

/**
 * Parse comma-separated allowed asset directories, falling back to defaults.
 */
export function parseAllowedAssetDirs(raw) {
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

/**
 * Normalize an Obsidian wikilink or Markdown link reference into a vault-relative POSIX path,
 * or return `null` for external URLs, pure anchors, or empty references.
 */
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
