import { existsSync, readdirSync, readFileSync } from "node:fs"
import { extname, relative, resolve, sep } from "node:path"
import matter from "gray-matter"
import { fromHtml } from "hast-util-from-html"
import type { Element, Root } from "hast"

function walkFiles(dir: string, ext: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "z_Assets" || entry.name === "static") return []
    const full = resolve(dir, entry.name)
    if (entry.isDirectory()) return walkFiles(full, ext)
    return entry.isFile() && extname(entry.name) === ext ? [full] : []
  })
}

function toPosix(root: string, filePath: string): string {
  return relative(root, filePath).split(sep).join("/")
}

function pickBestMatch(files: string[], root: string, query: string): string[] {
  const q = query.toLowerCase().replace(/^\/+|\/+$/g, "")
  const matches = files.filter((file) => toPosix(root, file).toLowerCase().includes(q))
  return matches.sort((a, b) => {
    const ra = toPosix(root, a).toLowerCase()
    const rb = toPosix(root, b).toLowerCase()
    const aExact =
      ra.endsWith(`/${q}.md`) || ra.endsWith(`/${q}.html`) || ra === `${q}.md` || ra === `${q}.html`
    const bExact =
      rb.endsWith(`/${q}.md`) || rb.endsWith(`/${q}.html`) || rb === `${q}.md` || rb === `${q}.html`
    if (aExact !== bExact) return aExact ? -1 : 1
    return ra.length - rb.length
  })
}

function inspectMarkdown(mdPath: string) {
  const raw = readFileSync(mdPath, "utf8")
  const parsed = matter(raw)
  const body = parsed.content

  const unresolvedDataview = body.match(/`=this\.[^`]+`/g) ?? []
  const unresolvedMetaBind = body.match(/`(?:INPUT|VIEW)\[[^\]]+\]`/g) ?? []
  const rawPfnLinks = body.match(/z_player_facing\//g) ?? []
  const leftoverMarkers = body.match(/::(?:pf|gm)\b/g) ?? []

  return {
    frontmatter: parsed.data,
    lineCount: raw.split(/\r?\n/).length,
    issues: {
      unresolvedDataview: unresolvedDataview.slice(0, 10),
      unresolvedMetaBind: unresolvedMetaBind.slice(0, 10),
      rawPfnLinkCount: rawPfnLinks.length,
      leftoverMarkers: leftoverMarkers.slice(0, 10),
    },
  }
}

function inspectHtml(htmlPath: string) {
  const tree: Root = fromHtml(readFileSync(htmlPath, "utf8"))
  const headings: string[] = []
  const callouts = new Set<string>()
  const maps: Array<Record<string, unknown>> = []
  let linkCount = 0
  let mediaCount = 0

  const getText = (node: unknown): string => {
    if (!node || typeof node !== "object") return ""
    const n = node as { type?: string; value?: string; children?: unknown[] }
    if (n.type === "text") return n.value ?? ""
    return (n.children ?? []).map(getText).join("")
  }

  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return
    const n = node as Element & { children?: unknown[] }
    if (n.type === "element") {
      if (n.tagName === "h1") headings.push(getText(n).trim())
      if (n.tagName === "a" && typeof n.properties?.href === "string") linkCount++
      if (["img", "video", "audio", "source"].includes(n.tagName)) mediaCount++
      if (typeof n.properties?.dataCallout === "string") {
        const meta = n.properties?.dataCalloutMetadata
        callouts.add(
          meta ? `${n.properties.dataCallout}|${String(meta)}` : n.properties.dataCallout,
        )
      }
      if (n.properties?.dataQzTtrpgMapCfg !== undefined) {
        const cfgRaw = String(n.properties.dataQzTtrpgMapCfg ?? "")
        const dataRaw = String(n.properties.dataQzTtrpgMapData ?? "")
        let cfg: Record<string, unknown> | null = null
        let data: Record<string, unknown> | null = null
        try {
          cfg = JSON.parse(cfgRaw) as Record<string, unknown>
        } catch {
          cfg = { parseError: true }
        }
        try {
          data = dataRaw ? (JSON.parse(dataRaw) as Record<string, unknown>) : null
        } catch {
          data = { parseError: true }
        }
        const layers = Array.isArray(data?.layers)
          ? (data.layers as Array<Record<string, unknown>>).map((l) => ({
              id: l.id,
              name: l.name,
              visible: l.visible,
            }))
          : []
        const markers = Array.isArray(data?.markers)
          ? (data.markers as Array<Record<string, unknown>>)
          : []
        maps.push({
          errorAttr: n.properties.dataQzTtrpgMapError ?? null,
          resolvedImageUrls: cfg?.resolvedImageUrls ?? [],
          layers,
          markerCount: markers.length,
          sampleMarkers: markers.slice(0, 5).map((m) => ({
            id: m.id,
            label: m.label ?? m.tooltip ?? null,
            resolvedHref: m.resolvedHref ?? null,
            layer: m.layer ?? null,
          })),
        })
      }
    }
    for (const child of n.children ?? []) walk(child)
  }

  walk(tree)

  return {
    h1: headings,
    linkCount,
    mediaCount,
    callouts: Array.from(callouts),
    maps,
  }
}

function main() {
  const query = process.argv.slice(2).find((a) => !a.startsWith("--"))
  if (!query) {
    console.error("Usage: npm run debug:note -- <slug-or-search-term>")
    process.exit(1)
  }

  const contentDir = resolve("content")
  const publicDir = resolve("public")

  const mdMatches = pickBestMatch(walkFiles(contentDir, ".md"), contentDir, query)
  const htmlMatches = pickBestMatch(walkFiles(publicDir, ".html"), publicDir, query)

  if (mdMatches.length === 0 && htmlMatches.length === 0) {
    console.error(`No matching player-facing note found in content/ or public/ for "${query}".`)
    process.exit(1)
  }

  const report: Record<string, unknown> = {
    query,
    matchedMarkdownFiles: mdMatches.slice(0, 10).map((f) => toPosix(contentDir, f)),
    matchedHtmlFiles: htmlMatches.slice(0, 10).map((f) => toPosix(publicDir, f)),
  }

  if (mdMatches[0]) {
    report.markdown = {
      path: toPosix(contentDir, mdMatches[0]),
      ...inspectMarkdown(mdMatches[0]),
    }
  }

  if (htmlMatches[0]) {
    report.html = {
      path: toPosix(publicDir, htmlMatches[0]),
      ...inspectHtml(htmlMatches[0]),
    }
  }

  console.log(JSON.stringify(report, null, 2))
}

main()
