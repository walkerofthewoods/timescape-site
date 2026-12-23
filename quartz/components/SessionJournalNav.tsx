import { resolveRelative } from "../util/path"
import { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "./types"
import { getSessionJournalNeighbors } from "../../scripts/session-journal-sort.mjs"

function getDisplayTitle(file: QuartzComponentProps["fileData"]): string {
  const title = file.frontmatter?.title?.trim()
  return title || file.slug?.split("/").pop() || ""
}

export default (() => {
  const SessionJournalNav: QuartzComponent = ({ fileData, allFiles }: QuartzComponentProps) => {
    if (!fileData.slug) return null

    const neighbors = getSessionJournalNeighbors(fileData, allFiles)
    if (!neighbors || (!neighbors.previous && !neighbors.next)) return null

    return (
      <nav class="session-journal-nav" aria-label="Session journal navigation">
        {neighbors.previous?.slug && (
          <a
            href={resolveRelative(fileData.slug, neighbors.previous.slug)}
            class="internal session-journal-nav__link session-journal-nav__link--prev"
            rel="prev"
          >
            <span class="session-journal-nav__eyebrow">
              <span aria-hidden="true">←</span> Previous Session
            </span>
            <span class="session-journal-nav__title">{getDisplayTitle(neighbors.previous)}</span>
          </a>
        )}
        {neighbors.next?.slug && (
          <a
            href={resolveRelative(fileData.slug, neighbors.next.slug)}
            class="internal session-journal-nav__link session-journal-nav__link--next"
            rel="next"
          >
            <span class="session-journal-nav__eyebrow">
              Next Session <span aria-hidden="true">→</span>
            </span>
            <span class="session-journal-nav__title">{getDisplayTitle(neighbors.next)}</span>
          </a>
        )}
      </nav>
    )
  }

  SessionJournalNav.displayName = "SessionJournalNav"
  return SessionJournalNav
}) satisfies QuartzComponentConstructor
