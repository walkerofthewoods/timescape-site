import assert from "node:assert/strict"
import test from "node:test"
import { extractPlayerFacingContent } from "./pfn.mjs"

test("extractPlayerFacingContent extracts ::pf blocks, zoommap fences, unclosed markers, and pfn whole notes", () => {
  const mixedMarkdown = [
    "---",
    "secret_dc: 18",
    "---",
    "Private GM intro.",
    "",
    "::pf",
    "First public paragraph.",
    "",
    "```zoommap",
    "imageBases:",
    "  - path: z_Assets/Vasloria_Map.jpg",
    "```",
    "::/pf",
    "",
    "Private GM middle section.",
    "```markdown",
    "::pf",
    "Fake marker inside code block",
    "::/pf",
    "```",
    "",
    "::pf",
    "Unclosed public ending.",
  ].join("\n")

  const extracted = extractPlayerFacingContent(mixedMarkdown)
  assert.equal(extracted.hasPlayerFacing, true)
  assert.equal(extracted.isWholeNote, false)
  assert.equal(extracted.hasMarkers, true)
  assert.match(extracted.body, /First public paragraph\./)
  assert.match(extracted.body, /z_Assets\/Vasloria_Map\.jpg/)
  assert.match(extracted.body, /Unclosed public ending\./)
  assert.doesNotMatch(extracted.body, /Private GM/)
  assert.doesNotMatch(extracted.body, /Fake marker inside code block/)

  const wholeNote = extractPlayerFacingContent("---\npfn: true\n---\n\nFull public map note\n")
  assert.equal(wholeNote.hasPlayerFacing, true)
  assert.equal(wholeNote.isWholeNote, true)
  assert.equal(wholeNote.body, "Full public map note")

  const falseWhole = extractPlayerFacingContent("---\npfn: false\n---\n\nOnly GM notes\n")
  assert.equal(falseWhole.hasPlayerFacing, false)

  const emptyTemplate = extractPlayerFacingContent("---\ntags: [template]\n---\n\n::pf\n\n::/pf\n")
  assert.equal(emptyTemplate.hasPlayerFacing, false)
})
