import type { ExplorerOptions } from "@quartz-community/explorer"
import type { FolderPageOptions } from "@quartz-community/folder-page"

export const explorerSortFn: NonNullable<ExplorerOptions["sortFn"]>
export const folderPageSortFn: NonNullable<FolderPageOptions["sort"]>

export interface SessionJournalFileLike {
  slug?: string
  frontmatter?: {
    title?: string
  }
}

export interface SessionJournalNeighbors<
  T extends SessionJournalFileLike = SessionJournalFileLike,
> {
  previous: T | null
  next: T | null
}

export function getSessionJournalNeighbors<T extends SessionJournalFileLike>(
  currentFile: T,
  allFiles: readonly T[],
): SessionJournalNeighbors<T> | null
