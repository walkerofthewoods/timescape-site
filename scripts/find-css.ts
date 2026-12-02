import { existsSync, readdirSync, readFileSync } from "node:fs"
import { extname, relative, resolve, sep } from "node:path"

interface StyleMatch {
  layer: "1-base-or-theme" | "2-plugin-component"
  file: string
  line: number
  text: string
}

const STYLE_EXTS = new Set([".scss", ".css"])

function walkStyles(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "test") return []
    const full = resolve(dir, entry.name)
    if (entry.isDirectory()) return walkStyles(full)
    return entry.isFile() && STYLE_EXTS.has(extname(entry.name)) ? [full] : []
  })
}

function collectStyleFiles(): Array<{ layer: StyleMatch["layer"]; file: string }> {
  const results: Array<{ layer: StyleMatch["layer"]; file: string }> = []

  for (const file of walkStyles(resolve("quartz/styles"))) {
    results.push({ layer: "1-base-or-theme", file })
  }

  const themesDir = resolve("node_modules/@quartz-themes")
  for (const file of walkStyles(themesDir)) {
    results.push({ layer: "1-base-or-theme", file })
  }

  const communityDir = resolve("node_modules/@quartz-community")
  for (const file of walkStyles(communityDir)) {
    results.push({ layer: "2-plugin-component", file })
  }

  return results
}

function main() {
  const args = process.argv.slice(2)
  const showAll = args.includes("--all")
  const query = args.find((a) => !a.startsWith("--"))
  if (!query) {
    console.error("Usage: npm run find:css -- <selector-or-property> [--all]")
    process.exit(1)
  }

  const needle = query.toLowerCase()
  const cwd = resolve(".")
  const matches: StyleMatch[] = []

  for (const { layer, file } of collectStyleFiles()) {
    const rel = relative(cwd, file).split(sep).join("/")
    const lines = readFileSync(file, "utf8").split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].toLowerCase().includes(needle)) {
        const trimmed = lines[i].trim()
        matches.push({
          layer,
          file: rel,
          line: i + 1,
          text: trimmed.length > 160 ? `${trimmed.slice(0, 160)}...` : trimmed,
        })
      }
    }
  }

  if (matches.length === 0) {
    console.log(`No style matches found for "${query}".`)
    return
  }

  const limit = 30
  const shown = showAll ? matches : matches.slice(0, limit)

  console.log(
    `Found ${matches.length} match(es) for "${query}" (note: layer 2 plugin CSS loads AFTER layer 1 index CSS):`,
  )
  for (const m of shown) {
    console.log(`  [${m.layer}] ${m.file}:${m.line}  ${m.text}`)
  }
  if (!showAll && matches.length > limit) {
    console.log(`  ...and ${matches.length - limit} more (pass --all to show all).`)
  }
}

main()
