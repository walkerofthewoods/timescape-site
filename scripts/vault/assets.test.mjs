import assert from "node:assert/strict"
import test from "node:test"
import { extractAssetReferences } from "./assets.mjs"
import { normalizeReference } from "./utils.mjs"

test("normalizeReference handles POSIX slashes, aliases, fragments, titles, and external URLs", () => {
  assert.equal(
    normalizeReference("  ./z_Assets\\Omund's Land.png#top|400  "),
    "z_Assets/Omund's Land.png",
  )
  assert.equal(normalizeReference('<z_Assets/Urland%20Map.jpg> "Map"'), "z_Assets/Urland Map.jpg")
  assert.equal(normalizeReference("z_Assets/world.png 'Title'"), "z_Assets/world.png")
  assert.equal(normalizeReference("../GM_Secrets/dungeon.png"), "../GM_Secrets/dungeon.png")
  assert.equal(normalizeReference("https://example.com/map.png"), null)
  assert.equal(normalizeReference("mailto:gm@example.com"), null)
  assert.equal(normalizeReference("#section-heading"), null)
  assert.equal(normalizeReference("   "), null)
})

test("extractAssetReferences ignores non-zoommap code blocks, external images, and note wikilinks", () => {
  const markdown = [
    "# Journal",
    "See [[Session 1.5.md]] and [[Dr. Vorona]] and ![[GM Secret.md]] and ![[GM Secret]].",
    "External: ![World](https://example.com/world.png)",
    "Local: ![Crest](z_Assets/crest.png) and ![[banner.webp|300]]",
    "",
    "```markdown",
    "![Fake](z_Assets/never-copy.png)",
    "![[fake-in-code.png]]",
    "```",
    "",
    "```zoommap",
    "imageBases:",
    "  - path: z_Assets/Vasloria_Map.jpg",
    "markers: z_Assets/Vasloria_Map.markers.json",
    "```",
  ].join("\n")

  const refs = extractAssetReferences(markdown)
  assert.deepEqual(refs.assetRefs.sort(), [
    "banner.webp",
    "z_Assets/Vasloria_Map.jpg",
    "z_Assets/crest.png",
  ])
  assert.deepEqual(refs.markerRefs, ["z_Assets/Vasloria_Map.markers.json"])
})
