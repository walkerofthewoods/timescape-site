import assert from "node:assert/strict"
import test from "node:test"
import {
  resolveObsidianInlineFields,
  resolvePublishedRelPath,
  rewritePlayerFacingLinks,
} from "./markdown.mjs"

test("rewritePlayerFacingLinks strips z_player_facing prefixes from wikilinks and markdown links in prose only", () => {
  const input = [
    "- [[z_player_facing/Locations/Capital/The Cauldron|The Cauldron]]",
    "- [[z_player_facing/Campaigns/The Condemned/NPCs/Guilds and Groups/House Vorona|House Vorona]]",
    "- [[z_player_facing/Locations/Capital/Capital#Key Districts|Capital]]",
    "- ![[z_player_facing/Locations/map.png|400]]",
    "- [The Cauldron](<z_player_facing/Locations/Capital/The Cauldron.md>)",
    "- [The Cauldron](z_player_facing/Locations/Capital/The%20Cauldron.md)",
    "- Unprefixed [[Locations/Capital/Capital|Capital]] and [Orden](https://example.com/orden)",
    "- Inline code `[[z_player_facing/Locations/KeepMe]]` and ``[Keep](z_player_facing/Keep.md)``",
    "```markdown",
    "[[z_player_facing/Locations/InFence]]",
    "[InFence](z_player_facing/InFence.md)",
    "```",
  ].join("\r\n")

  const expected = [
    "- [[Locations/Capital/The Cauldron|The Cauldron]]",
    "- [[Campaigns/The Condemned/NPCs/Guilds and Groups/House Vorona|House Vorona]]",
    "- [[Locations/Capital/Capital#Key Districts|Capital]]",
    "- ![[Locations/map.png|400]]",
    "- [The Cauldron](<Locations/Capital/The Cauldron.md>)",
    "- [The Cauldron](Locations/Capital/The%20Cauldron.md)",
    "- Unprefixed [[Locations/Capital/Capital|Capital]] and [Orden](https://example.com/orden)",
    "- Inline code `[[z_player_facing/Locations/KeepMe]]` and ``[Keep](z_player_facing/Keep.md)``",
    "```markdown",
    "[[z_player_facing/Locations/InFence]]",
    "[InFence](z_player_facing/InFence.md)",
    "```",
  ].join("\r\n")

  assert.equal(rewritePlayerFacingLinks(input), expected)
})

test("resolveObsidianInlineFields resolves Dataview and Meta Bind expressions cleanly", () => {
  const input = [
    "---",
    "publish: true",
    'ignored: "`=this.secret`"',
    "---",
    "",
    "> [!infobox] Session Details",
    "> # `=this.file.name`",
    "> Type | Stat |",
    "> ---|---|",
    "> Victories earned (this session) | `INPUT[number:victoriesEarnedThisSession]` |",
    "> In-world start time | `INPUT[text(placeholder('Day 1 - Morning: Start')):inWorldStartTime]` |",
    "> In-world end time | `INPUT[text(placeholder('Day 1 - Evening')):inWorldEndTime]` |",
    "> Session Date | `=this.sessionDate` |",
    "> Active Factions | `=this.factions` |",
    "> View Target | `VIEW[{respites}]` |",
    "> Explicit Frontmatter | `INPUT[number:frontmatter^respites]` |",
    "> Nested | `=this.stats.renown` |",
    "> Missing Field | `=this.missingField` |",
    "> Prototype Guard | `=this.__proto__` |",
    "> Cross File | `INPUT[text:OtherNote#secret]` |",
    "",
    "```markdown",
    "`=this.file.name`",
    "`INPUT[number:victoriesEarnedThisSession]`",
    "```",
  ].join("\n")

  const output = resolveObsidianInlineFields(input, {
    noteName: "2026-12-01",
    frontmatter: {
      victoriesEarnedThisSession: 0,
      inWorldStartTime: "Day 1 - Dusk",
      inWorldEndTime: "",
      sessionDate: new Date("2026-12-01T00:00:00Z"),
      factions: ["[[House Vorona|Vorona]]", "[[The Rasp]]"],
      respites: 2,
      stats: { renown: 3 },
    },
  })

  assert.match(output, /^ignored: "`=this\.secret`"/m)
  assert.match(output, /> # 2026-12-01/)
  assert.match(output, /> Victories earned \(this session\) \| 0 \|/)
  assert.match(output, /> In-world start time \| Day 1 - Dusk \|/)
  assert.match(output, /> In-world end time \| — \|/)
  assert.match(output, /> Session Date \| 2026-12-01 \|/)
  assert.match(output, /> Active Factions \| \[\[House Vorona\\\|Vorona\]\], \[\[The Rasp\]\] \|/)
  assert.match(output, /> View Target \| 2 \|/)
  assert.match(output, /> Explicit Frontmatter \| 2 \|/)
  assert.match(output, /> Nested \| 3 \|/)
  assert.match(output, /> Missing Field \| — \|/)
  assert.match(output, /> Prototype Guard \| — \|/)
  assert.match(output, /> Cross File \| `INPUT\[text:OtherNote#secret\]` \|/)
  assert.match(
    output,
    /```markdown\n`=this\.file\.name`\n`INPUT\[number:victoriesEarnedThisSession\]`\n```/,
  )
})

test("resolvePublishedRelPath falls back cleanly when no vault directory is provided", () => {
  assert.equal(
    resolvePublishedRelPath(
      '---\npfn-source: "Campaigns/Heroes/New.md"\n---\nBody',
      "Campaigns/Heroes/Old.md",
    ),
    "Campaigns/Heroes/Old.md",
  )
})
