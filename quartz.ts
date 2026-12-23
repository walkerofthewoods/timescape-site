import { loadQuartzConfig, loadQuartzLayout } from "./quartz/plugins/loader/config-loader"
import * as ExternalPlugin from "./.quartz/plugins"
import SessionJournalNav from "./quartz/components/SessionJournalNav"
import { explorerSortFn, folderPageSortFn } from "./scripts/session-journal-sort.mjs"

ExternalPlugin.Explorer({
  sortFn: explorerSortFn,
})

ExternalPlugin.FolderPage({
  sort: folderPageSortFn,
})

const config = await loadQuartzConfig()
const baseLayout = await loadQuartzLayout()
const contentAfterBody =
  baseLayout.byPageType.content?.afterBody ?? baseLayout.defaults.afterBody ?? []

export default config
export const layout = await loadQuartzLayout({
  byPageType: {
    content: {
      afterBody: [SessionJournalNav(), ...contentAfterBody],
    },
  },
})
