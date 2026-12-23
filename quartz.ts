import { loadQuartzConfig, loadQuartzLayout } from "./quartz/plugins/loader/config-loader"
import * as ExternalPlugin from "./.quartz/plugins"
import { explorerSortFn, folderPageSortFn } from "./scripts/session-journal-sort.mjs"

ExternalPlugin.Explorer({
  sortFn: explorerSortFn,
})

ExternalPlugin.FolderPage({
  sort: folderPageSortFn,
})

const config = await loadQuartzConfig()
export default config
export const layout = await loadQuartzLayout()
