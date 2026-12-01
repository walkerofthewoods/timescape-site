import { existsSync } from "node:fs"
import { readdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { normalizeMapIconKey } from "./sync-vault.mjs"

function decodeAttribute(value) {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
}

function encodeAttribute(value) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
}

function slugifySegment(segment) {
  return segment
    .replace(/\s/g, "-")
    .replace(/&/g, "-and-")
    .replace(/%/g, "-percent")
    .replace(/\?/g, "")
    .replace(/#/g, "")
    .replace(/[<>:"|*]/g, "")
    .toLowerCase()
}

function slugifyAnchor(anchor) {
  return anchor
    .trim()
    .replace(/^\^/, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s+/g, "-")
}

export function slugifyLinkTarget(rawLink) {
  if (typeof rawLink !== "string") return { slugPath: "", anchor: "" }
  let cleaned = rawLink.trim()
  if (cleaned.startsWith("[[") && cleaned.endsWith("]]")) {
    cleaned = cleaned.slice(2, -2).trim()
  }
  const pipeIdx = cleaned.indexOf("|")
  if (pipeIdx !== -1) cleaned = cleaned.slice(0, pipeIdx).trim()
  if (cleaned.startsWith("<") && cleaned.endsWith(">")) {
    cleaned = cleaned.slice(1, -1).trim()
  }

  const hashIdx = cleaned.indexOf("#")
  const rawPath = (hashIdx === -1 ? cleaned : cleaned.slice(0, hashIdx)).trim()
  const rawAnchor = hashIdx === -1 ? "" : cleaned.slice(hashIdx + 1)
  const anchor = rawAnchor ? `#${slugifyAnchor(rawAnchor)}` : ""

  const hadTrailingSlash = rawPath.endsWith("/")
  let stripped = rawPath
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/|\/)+/, "")
    .replace(/^z_player_facing\//i, "")
    .replace(/\.md$/i, "")
    .replace(/\/+$/, "")

  if (!stripped) {
    return { slugPath: "", anchor }
  }

  const segments = stripped.split("/").filter(Boolean).map(slugifySegment)
  if (hadTrailingSlash && segments[segments.length - 1] !== "index") {
    segments.push("index")
  } else if (
    segments.length >= 2 &&
    segments[segments.length - 1] === segments[segments.length - 2]
  ) {
    segments[segments.length - 1] = "index"
  }

  return { slugPath: segments.join("/"), anchor }
}

export function buildSlugResolver(contentIndex, basePath = "") {
  const prefix = basePath.replace(/\/+$/, "")
  const byFullSlug = new Map()
  const basenameCandidates = new Map()

  const toPublicHref = (slug) => {
    if (slug === "index") return prefix ? `${prefix}/` : "/"
    if (slug.endsWith("/index")) {
      const folder = slug.slice(0, -"index".length)
      return `${prefix}/${folder}`
    }
    return `${prefix}/${slug}`
  }

  for (const slug of Object.keys(contentIndex ?? {})) {
    const href = toPublicHref(slug)
    byFullSlug.set(slug, href)
    if (slug.endsWith("/index")) {
      const folderSlug = slug.slice(0, -"/index".length)
      byFullSlug.set(folderSlug, href)
    }

    if (slug === "index" || slug.startsWith("tags/")) continue
    const baseSlug = slug.endsWith("/index") ? slug.slice(0, -"/index".length) : slug
    const lastSegment = baseSlug.split("/").pop()
    if (!lastSegment) continue
    const list = basenameCandidates.get(lastSegment) ?? []
    list.push(href)
    basenameCandidates.set(lastSegment, list)
  }

  const byUniqueBasename = new Map()
  for (const [basename, hrefs] of basenameCandidates) {
    if (hrefs.length === 1) {
      byUniqueBasename.set(basename, hrefs[0])
    }
  }

  return function resolveMarkerHref(rawLink) {
    if (typeof rawLink !== "string" || !rawLink.trim()) return null
    const trimmed = rawLink.trim()
    if (/^https?:\/\//i.test(trimmed)) return trimmed

    const { slugPath, anchor } = slugifyLinkTarget(trimmed)
    if (!slugPath) return null

    const normalizedPrefix = prefix.replace(/^\/+/, "")
    const withoutBasePrefix =
      normalizedPrefix && slugPath.startsWith(`${normalizedPrefix}/`)
        ? slugPath.slice(normalizedPrefix.length + 1)
        : slugPath

    const matchedHref =
      byFullSlug.get(withoutBasePrefix) ??
      (!withoutBasePrefix.includes("/") ? byUniqueBasename.get(withoutBasePrefix) : undefined)

    return matchedHref ? `${matchedHref}${anchor}` : null
  }
}

export function prefixMapAssetUrls(html, basePath, { resolveMarkerHref } = {}) {
  const prefix = basePath.replace(/\/+$/, "")

  let output = html.replace(/data-qz-ttrpg-map-cfg="([^"]*)"/g, (attribute, encodedConfig) => {
    const config = JSON.parse(decodeAttribute(encodedConfig))
    let changed = false

    for (const image of config.resolvedImageUrls ?? []) {
      if ("sourcePath" in image) {
        delete image.sourcePath
        changed = true
      }

      if (
        !prefix ||
        typeof image.url !== "string" ||
        !image.url.startsWith("/") ||
        image.url.startsWith("//") ||
        image.url === prefix ||
        image.url.startsWith(`${prefix}/`)
      ) {
        continue
      }

      image.url = `${prefix}${image.url}`
      changed = true
    }

    return changed
      ? `data-qz-ttrpg-map-cfg="${encodeAttribute(JSON.stringify(config))}"`
      : attribute
  })

  output = output.replace(/data-qz-ttrpg-map-data="([^"]*)"/g, (attribute, encodedData) => {
    let data
    try {
      data = JSON.parse(decodeAttribute(encodedData))
    } catch {
      return attribute
    }

    let changed = false

    if (Array.isArray(data.markers)) {
      for (const marker of data.markers) {
        if (!marker || typeof marker !== "object") continue

        if (typeof marker.iconKey === "string") {
          const normalizedIcon = normalizeMapIconKey(marker.iconKey)
          if (normalizedIcon !== marker.iconKey) {
            marker.iconKey = normalizedIcon
            changed = true
          }
        }

        const rawTarget = marker.link ?? marker.resolvedHref
        if (typeof rawTarget === "string" && resolveMarkerHref) {
          if (/^https?:\/\//i.test(rawTarget.trim())) continue
          const resolved = resolveMarkerHref(rawTarget)
          if (resolved) {
            if (marker.resolvedHref !== resolved) {
              marker.resolvedHref = resolved
              changed = true
            }
            if ("link" in marker) {
              delete marker.link
              changed = true
            }
          } else {
            if ("resolvedHref" in marker) {
              delete marker.resolvedHref
              changed = true
            }
            if ("link" in marker) {
              delete marker.link
              changed = true
            }
          }
        }
      }
    }

    if (data.pinSizeOverrides && typeof data.pinSizeOverrides === "object") {
      const normalizedOverrides = {}
      let overrideChanged = false
      for (const [key, value] of Object.entries(data.pinSizeOverrides)) {
        const normalizedKey = normalizeMapIconKey(key)
        if (normalizedKey !== key) overrideChanged = true
        normalizedOverrides[normalizedKey] = value
      }
      if (overrideChanged) {
        data.pinSizeOverrides = normalizedOverrides
        changed = true
      }
    }

    return changed ? `data-qz-ttrpg-map-data="${encodeAttribute(JSON.stringify(data))}"` : attribute
  })

  return output
}

async function findHtmlFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []

  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await findHtmlFiles(entryPath)))
    } else if (entry.isFile() && entry.name.endsWith(".html")) {
      files.push(entryPath)
    }
  }

  return files
}

export async function fixMapAssetPaths(outputDirectory) {
  const htmlFiles = await findHtmlFiles(outputDirectory)
  const contentIndexPath = path.join(outputDirectory, "static", "contentIndex.json")
  let contentIndex = null
  if (existsSync(contentIndexPath)) {
    try {
      contentIndex = JSON.parse(await readFile(contentIndexPath, "utf8"))
    } catch {
      contentIndex = null
    }
  }

  let updated = 0

  for (const file of htmlFiles) {
    const html = await readFile(file, "utf8")
    if (!html.includes("data-qz-ttrpg-map-cfg=")) continue

    const basePathMatch = html.match(/<body\b[^>]*\bdata-basepath(?:="([^"]*)")?(?=[\s>])/)
    if (!basePathMatch) {
      throw new Error(`Map configuration found without a data-basepath in ${file}`)
    }

    const basePath = decodeAttribute(basePathMatch[1] ?? "")
    const resolveMarkerHref = contentIndex ? buildSlugResolver(contentIndex, basePath) : undefined
    const output = prefixMapAssetUrls(html, basePath, { resolveMarkerHref })
    if (output !== html) {
      await writeFile(file, output, "utf8")
      updated++
    }
  }

  return updated
}

const scriptPath = fileURLToPath(import.meta.url)
if (process.argv[1] && path.resolve(process.argv[1]) === scriptPath) {
  const outputDirectory = path.resolve(process.argv[2] ?? "public")
  const updated = await fixMapAssetPaths(outputDirectory)
  console.log(`Updated map asset paths in ${updated} HTML file(s).`)
}
