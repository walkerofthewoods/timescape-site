import assert from "node:assert/strict"
import test from "node:test"
import { explorerSortFn, folderPageSortFn } from "./session-journal-sort.mjs"

function deserializeExplorerSort(fn) {
  return new Function("a", "b", `return (${fn.toString()})(a, b)`)
}

function makeExplorerNode(pathSegments, displayName, { isFolder = false } = {}) {
  return {
    slugSegments: pathSegments,
    slugSegment: pathSegments[pathSegments.length - 1] ?? "",
    displayName,
    isFolder,
    data: isFolder ? null : { slug: pathSegments.join("/") },
    children: [],
  }
}

function makePageData(slug, title, modifiedIso, defaultDateType = "modified") {
  return {
    slug,
    defaultDateType,
    dates: modifiedIso
      ? {
          created: new Date(modifiedIso),
          modified: new Date(modifiedIso),
          published: new Date(modifiedIso),
        }
      : undefined,
    frontmatter: { title, tags: [] },
  }
}

for (const [label, sortFn] of [
  ["direct", explorerSortFn],
  ["deserialized", deserializeExplorerSort(explorerSortFn)],
]) {
  test(`explorerSortFn (${label}): sorts session journals newest first with undated notes in the middle and Prologue last`, () => {
    const base = ["campaigns", "the-condemned", "session-journals"]
    const items = [
      makeExplorerNode([...base, "prologue"], "Prologue"),
      makeExplorerNode([...base, "2026-12-01"], "2026-12-01"),
      makeExplorerNode([...base, "campaign-recap"], "Campaign Recap"),
      makeExplorerNode([...base, "2026-12-15"], "2026-12-15"),
      makeExplorerNode([...base, "2026-12-08"], "2026-12-08"),
      makeExplorerNode([...base, "2026-12-08-part-2"], "2026-12-08 Part 2"),
      makeExplorerNode([...base, "interlude"], "Interlude"),
      makeExplorerNode([...base, "arc-notes"], "Arc Notes", { isFolder: true }),
    ]

    items.sort(sortFn)
    assert.deepEqual(
      items.map((item) => item.displayName),
      [
        "Arc Notes",
        "2026-12-15",
        "2026-12-08 Part 2",
        "2026-12-08",
        "2026-12-01",
        "Campaign Recap",
        "Interlude",
        "Prologue",
      ],
    )
  })

  test(`explorerSortFn (${label}): sorts files inside nested Session Journals subfolders`, () => {
    const base = ["campaigns", "the-condemned", "session-journals", "act-1"]
    const items = [
      makeExplorerNode([...base, "prologue"], "Prologue"),
      makeExplorerNode([...base, "2026-12-01"], "2026-12-01"),
      makeExplorerNode([...base, "2026-12-08"], "2026-12-08"),
    ]

    items.sort(sortFn)
    assert.deepEqual(
      items.map((item) => item.displayName),
      ["2026-12-08", "2026-12-01", "Prologue"],
    )
  })

  test(`explorerSortFn (${label}): preserves default alphabetical numeric order outside Session Journals`, () => {
    const base = ["campaigns", "the-condemned", "npcs"]
    const items = [
      makeExplorerNode([...base, "prologue"], "Prologue"),
      makeExplorerNode([...base, "item-10"], "Item 10"),
      makeExplorerNode([...base, "2026-12-08"], "2026-12-08"),
      makeExplorerNode([...base, "item-2"], "Item 2"),
      makeExplorerNode([...base, "2026-12-01"], "2026-12-01"),
      makeExplorerNode([...base, "guilds"], "Guilds", { isFolder: true }),
    ]

    items.sort(sortFn)
    assert.deepEqual(
      items.map((item) => item.displayName),
      ["Guilds", "2026-12-01", "2026-12-08", "Item 2", "Item 10", "Prologue"],
    )
  })
}

test("folderPageSortFn: orders Session Journals newest first with Prologue last even when older entries have newer mtimes", () => {
  const base = "campaigns/the-condemned/session-journals"
  const pages = [
    makePageData(`${base}/prologue`, "Prologue", "2026-12-20T00:00:00Z"),
    makePageData(`${base}/2026-12-01`, "2026-12-01", "2026-12-19T00:00:00Z"),
    makePageData(`${base}/2026-12-15`, "2026-12-15", "2026-12-02T00:00:00Z"),
    makePageData(`${base}/interlude`, "Interlude", "2026-12-18T00:00:00Z"),
    makePageData(`${base}/2026-12-08`, "2026-12-08", "2026-12-03T00:00:00Z"),
    makePageData(`${base}/2026-12-08-part-2`, "2026-12-08 Part 2", "2026-12-01T00:00:00Z"),
    makePageData(`${base}/campaign-recap`, "Campaign Recap", "2026-12-17T00:00:00Z"),
    {
      slug: `${base}/arc-notes/index`,
      dates: {
        created: new Date("2026-11-01T00:00:00Z"),
        modified: new Date("2026-11-01T00:00:00Z"),
        published: new Date("2026-11-01T00:00:00Z"),
      },
      frontmatter: { title: "Arc Notes", tags: [] },
    },
  ]

  pages.sort(folderPageSortFn)
  assert.deepEqual(
    pages.map((page) => page.frontmatter.title),
    [
      "Arc Notes",
      "2026-12-15",
      "2026-12-08 Part 2",
      "2026-12-08",
      "2026-12-01",
      "Campaign Recap",
      "Interlude",
      "Prologue",
    ],
  )
})

test("folderPageSortFn: preserves default folder-first, date-descending, and title tie-break outside Session Journals", () => {
  const base = "campaigns/the-condemned/npcs"
  const pages = [
    makePageData(`${base}/zeta`, "Zeta", "2026-12-01T00:00:00Z"),
    makePageData(`${base}/alpha`, "Alpha", "2026-12-01T00:00:00Z"),
    makePageData(`${base}/newest`, "Newest", "2026-12-10T00:00:00Z"),
    makePageData(`${base}/undated`, "Undated", null),
    {
      slug: `${base}/virtual-b/index`,
      dates: {
        created: new Date("2026-12-05T00:00:00Z"),
        modified: new Date("2026-12-05T00:00:00Z"),
        published: new Date("2026-12-05T00:00:00Z"),
      },
      frontmatter: { title: "Virtual B", tags: [] },
    },
    {
      slug: `${base}/virtual-a/index`,
      dates: {
        created: new Date("2026-12-05T00:00:00Z"),
        modified: new Date("2026-12-05T00:00:00Z"),
        published: new Date("2026-12-05T00:00:00Z"),
      },
      frontmatter: { title: "Virtual A", tags: [] },
    },
  ]

  pages.sort(folderPageSortFn)
  assert.deepEqual(
    pages.map((page) => page.frontmatter.title),
    ["Virtual A", "Virtual B", "Newest", "Alpha", "Zeta", "Undated"],
  )
})
