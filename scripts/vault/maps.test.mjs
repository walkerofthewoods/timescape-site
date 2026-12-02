import assert from "node:assert/strict"
import test from "node:test"
import { isHiddenOrGmLayer, normalizeMapIconKey, sanitizeMarkerDataForPlayers } from "./maps.mjs"

test("normalizeMapIconKey, isHiddenOrGmLayer, and sanitizeMarkerDataForPlayers filter spoilers cleanly", () => {
  assert.equal(normalizeMapIconKey("pinRed"), "pin-red")
  assert.equal(normalizeMapIconKey("pinBlue"), "pin-blue")
  assert.equal(normalizeMapIconKey("castle"), "castle")

  assert.equal(isHiddenOrGmLayer({ id: "gm-only", name: "Public", visible: true }), true)
  assert.equal(isHiddenOrGmLayer({ id: "layer-1", name: "GM Notes", visible: true }), true)
  assert.equal(isHiddenOrGmLayer({ id: "hidden", name: "Hidden", visible: false }), true)
  assert.equal(isHiddenOrGmLayer({ id: "default", name: "Default", visible: true }), false)

  const sanitized = sanitizeMarkerDataForPlayers({
    layers: [
      { id: "default", name: "Default", visible: true },
      { id: "gm-only", name: "GM Only", visible: false },
    ],
    markers: [
      { id: "m1", layer: "default", iconKey: "pinRed" },
      { id: "m2", layer: "gm-only", iconKey: "skull", tooltip: "AMBUSH" },
    ],
    drawLayers: [
      { id: "d1", name: "Roads", visible: true },
      { id: "d2", name: "GM Frontiers", visible: true },
    ],
    drawings: [
      { id: "s1", layerId: "d1", visible: true },
      { id: "s2", layerId: "d1", visible: false },
      { id: "s3", layerId: "d2", visible: true },
    ],
    overlays: [
      { path: "z_Assets/Public.png", visible: true },
      { path: "z_Assets/Secret.png", visible: false },
    ],
    pinSizeOverrides: { pinRed: 36, star: 24 },
    secondScreen: { enabled: true },
  })

  assert.equal("secondScreen" in sanitized, false)
  assert.deepEqual(
    sanitized.layers.map((layer) => layer.id),
    ["default"],
  )
  assert.deepEqual(sanitized.markers, [{ id: "m1", layer: "default", iconKey: "pin-red" }])
  assert.deepEqual(
    sanitized.drawLayers.map((layer) => layer.id),
    ["d1"],
  )
  assert.deepEqual(
    sanitized.drawings.map((drawing) => drawing.id),
    ["s1"],
  )
  assert.deepEqual(sanitized.overlays, [{ path: "z_Assets/Public.png", visible: true }])
  assert.deepEqual(sanitized.pinSizeOverrides, { "pin-red": 36, star: 24 })
})

test("sanitizeMarkerDataForPlayers remaps moved and renamed marker links while filtering GM markers", () => {
  const pathRemap = new Map([
    [
      "Campaigns/The Condemned/Locations/Abbey of Saint Iphicrates.md",
      "Campaigns/The Condemned/Locations/Capital/Abbey of Saint Iphicrates.md",
    ],
  ])

  const sanitized = sanitizeMarkerDataForPlayers(
    {
      layers: [
        { id: "default", name: "Default", visible: true },
        { id: "gm-only", name: "GM Only", visible: false },
      ],
      markers: [
        {
          id: "m1",
          layer: "default",
          link: "z_player_facing/Campaigns/The Condemned/Locations/Abbey of Saint Iphicrates",
        },
        {
          id: "m2",
          layer: "gm-only",
          link: "Campaigns/The Condemned/Locations/Secret",
        },
      ],
    },
    { pathRemap },
  )

  assert.deepEqual(sanitized.markers, [
    {
      id: "m1",
      layer: "default",
      link: "Campaigns/The Condemned/Locations/Capital/Abbey of Saint Iphicrates",
    },
  ])
})
