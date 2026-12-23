const DATE_JOURNAL_RE = /^(\d{4}-\d{2}-\d{2})(?:$|[\s_-])/
const PROLOGUE_JOURNAL_RE = /^prologue(?:$|[\s_-])/i

function isFolderSlug(slug) {
  return (
    slug.endsWith("/") ||
    slug === "index" ||
    slug === "index.md" ||
    slug === "index.html" ||
    slug.endsWith("/index") ||
    slug.endsWith("/index.md") ||
    slug.endsWith("/index.html")
  )
}

function isInSessionJournals(slug) {
  const segments = slug.split("/")
  for (let i = 0; i < segments.length - 1; i++) {
    if (segments[i].toLowerCase() === "session-journals") return true
  }
  return false
}

function classifySessionJournal(slugSegment, title) {
  const seg = (slugSegment || "").trim()
  const name = (title || "").trim()
  const label = name || seg
  const dateMatch = seg.match(DATE_JOURNAL_RE) || name.match(DATE_JOURNAL_RE)
  if (dateMatch) return { tier: 0, date: dateMatch[1], label }
  if (PROLOGUE_JOURNAL_RE.test(seg) || PROLOGUE_JOURNAL_RE.test(name)) {
    return { tier: 2, date: "", label }
  }
  return { tier: 1, date: "", label }
}

/**
 * Self-contained comparator for `@quartz-community/explorer`.
 *
 * IMPORTANT: Explorer serializes `sortFn.toString()` into HTML `data-data-fns` and executes it
 * in the browser via `new Function(...)`, while Quartz bundles `quartz.ts` with esbuild
 * `keepNames: true`. Do NOT reference outer variables/helpers or define inner functions here.
 */
export function explorerSortFn(a, b) {
  if (!a.isFolder && b.isFolder) return 1
  if (a.isFolder && !b.isFolder) return -1

  if (!a.isFolder && !b.isFolder) {
    const aSegs = Array.isArray(a.slugSegments) ? a.slugSegments : []
    const bSegs = Array.isArray(b.slugSegments) ? b.slugSegments : []
    let aInJournals = false
    let bInJournals = false
    for (let i = 0; i < aSegs.length - 1; i++) {
      if ((aSegs[i] || "").toLowerCase() === "session-journals") {
        aInJournals = true
        break
      }
    }
    for (let i = 0; i < bSegs.length - 1; i++) {
      if ((bSegs[i] || "").toLowerCase() === "session-journals") {
        bInJournals = true
        break
      }
    }

    if (aInJournals && bInJournals) {
      const dateRe = /^(\d{4}-\d{2}-\d{2})(?:$|[\s_-])/
      const prologueRe = /^prologue(?:$|[\s_-])/i

      const aSeg = (a.slugSegment || "").trim()
      const aName = (a.displayName || "").trim()
      const aLabel = aName || aSeg
      const aDateMatch = aSeg.match(dateRe) || aName.match(dateRe)
      const aTier = aDateMatch ? 0 : prologueRe.test(aSeg) || prologueRe.test(aName) ? 2 : 1

      const bSeg = (b.slugSegment || "").trim()
      const bName = (b.displayName || "").trim()
      const bLabel = bName || bSeg
      const bDateMatch = bSeg.match(dateRe) || bName.match(dateRe)
      const bTier = bDateMatch ? 0 : prologueRe.test(bSeg) || prologueRe.test(bName) ? 2 : 1

      if (aTier !== bTier) return aTier - bTier
      if (aTier === 0) {
        const dateDiff = bDateMatch[1].localeCompare(aDateMatch[1])
        if (dateDiff !== 0) return dateDiff
        return bLabel.localeCompare(aLabel, undefined, { numeric: true, sensitivity: "base" })
      }
      return aLabel.localeCompare(bLabel, undefined, { numeric: true, sensitivity: "base" })
    }
  }

  return (a.displayName || "").localeCompare(b.displayName || "", undefined, {
    numeric: true,
    sensitivity: "base",
  })
}

/**
 * Comparator for `@quartz-community/folder-page`.
 * Orders Session Journals newest-first with Prologue at the bottom regardless of file mtime,
 * and preserves the default folder-first + date-descending + title order elsewhere.
 */
export function folderPageSortFn(f1, f2) {
  const f1Slug = f1.slug ?? ""
  const f2Slug = f2.slug ?? ""
  const f1IsFolder = isFolderSlug(f1Slug)
  const f2IsFolder = isFolderSlug(f2Slug)
  if (f1IsFolder && !f2IsFolder) return -1
  if (!f1IsFolder && f2IsFolder) return 1

  if (!f1IsFolder && !f2IsFolder && isInSessionJournals(f1Slug) && isInSessionJournals(f2Slug)) {
    const aSeg = f1Slug.split("/").pop() ?? ""
    const bSeg = f2Slug.split("/").pop() ?? ""
    const aInfo = classifySessionJournal(aSeg, f1.frontmatter?.title ?? "")
    const bInfo = classifySessionJournal(bSeg, f2.frontmatter?.title ?? "")

    if (aInfo.tier !== bInfo.tier) return aInfo.tier - bInfo.tier
    if (aInfo.tier === 0) {
      const dateDiff = bInfo.date.localeCompare(aInfo.date)
      if (dateDiff !== 0) return dateDiff
      return bInfo.label.localeCompare(aInfo.label, undefined, {
        numeric: true,
        sensitivity: "base",
      })
    }
    return aInfo.label.localeCompare(bInfo.label, undefined, {
      numeric: true,
      sensitivity: "base",
    })
  }

  const d1 = f1.defaultDateType ? f1.dates?.[f1.defaultDateType] : undefined
  const d2 = f2.defaultDateType ? f2.dates?.[f2.defaultDateType] : undefined
  if (d1 && d2) {
    const diff = d2.getTime() - d1.getTime()
    if (diff !== 0) return diff
  } else if (d1 && !d2) {
    return -1
  } else if (!d1 && d2) {
    return 1
  }

  const f1Title = (f1.frontmatter?.title ?? "").toLowerCase()
  const f2Title = (f2.frontmatter?.title ?? "").toLowerCase()
  return f1Title.localeCompare(f2Title)
}

function getParentFolder(slug) {
  const normalized = (slug ?? "").replace(/^\/+|\/+$/g, "")
  if (!normalized || isFolderSlug(normalized) || !isInSessionJournals(normalized)) {
    return null
  }
  const segments = normalized.split("/")
  if (segments.length < 2) return null
  return segments.slice(0, -1).join("/")
}

function compareSessionJournalsChronological(f1, f2) {
  const f1Slug = f1.slug ?? ""
  const f2Slug = f2.slug ?? ""
  const aSeg = f1Slug.split("/").pop() ?? ""
  const bSeg = f2Slug.split("/").pop() ?? ""
  const aInfo = classifySessionJournal(aSeg, f1.frontmatter?.title ?? "")
  const bInfo = classifySessionJournal(bSeg, f2.frontmatter?.title ?? "")

  if (aInfo.tier !== bInfo.tier) return bInfo.tier - aInfo.tier
  if (aInfo.tier === 0) {
    const dateDiff = aInfo.date.localeCompare(bInfo.date)
    if (dateDiff !== 0) return dateDiff
  }
  const labelDiff = aInfo.label.localeCompare(bInfo.label, undefined, {
    numeric: true,
    sensitivity: "base",
  })
  if (labelDiff !== 0) return labelDiff
  return f1Slug.localeCompare(f2Slug, undefined, { numeric: true, sensitivity: "base" })
}

/**
 * Returns chronological `{ previous, next }` siblings for a Session Journal page within
 * the same `Session Journals` folder (Prologue first -> undated -> oldest -> newest).
 */
export function getSessionJournalNeighbors(currentFile, allFiles) {
  if (!currentFile?.slug || !Array.isArray(allFiles)) return null
  const currentFolder = getParentFolder(currentFile.slug)
  if (!currentFolder) return null

  const currentFolderKey = currentFolder.toLowerCase()
  const currentSlugKey = currentFile.slug.toLowerCase()
  const seen = new Set()
  const siblings = []

  for (const file of allFiles) {
    if (!file?.slug) continue
    const folder = getParentFolder(file.slug)
    if (!folder || folder.toLowerCase() !== currentFolderKey) continue
    const slugKey = file.slug.toLowerCase()
    if (seen.has(slugKey)) continue
    seen.add(slugKey)
    siblings.push(file)
  }

  siblings.sort(compareSessionJournalsChronological)
  const currentIndex = siblings.findIndex((f) => f.slug.toLowerCase() === currentSlugKey)
  if (currentIndex === -1 || siblings.length <= 1) return null

  return {
    previous: currentIndex > 0 ? siblings[currentIndex - 1] : null,
    next: currentIndex < siblings.length - 1 ? siblings[currentIndex + 1] : null,
  }
}
