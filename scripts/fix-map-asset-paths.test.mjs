import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import {
  buildSlugResolver,
  fixMapAssetPaths,
  prefixMapAssetUrls,
  slugifyLinkTarget,
} from "./fix-map-asset-paths.mjs"

function mapHtml(url, { sourcePath, bodyAttrs = "" } = {}) {
  const image = { url }
  if (sourcePath !== undefined) image.sourcePath = sourcePath
  const config = {
    resolvedImageUrls: [image],
  }
  const encoded = JSON.stringify(config).replace(/&/g, "&amp;").replace(/"/g, "&quot;")
  return `<html lang="en"><body ${bodyAttrs}><div data-qz-ttrpg-map-cfg="${encoded}"></div></body></html>`
}

function mapConfig(html) {
  const encoded = html.match(/data-qz-ttrpg-map-cfg="([^"]*)"/)?.[1]
  assert.ok(encoded)
  return JSON.parse(encoded.replace(/&quot;/g, '"').replace(/&amp;/g, "&"))
}

test("keeps root-relative map assets site-root-relative, strips redundant basePath, and strips sourcePath", () => {
  const output = prefixMapAssetUrls(
    mapHtml("/z_Assets/world map.jpg", { sourcePath: "C:\\vault\\z_Assets\\world map.jpg" }),
    "/timescape-site",
  )
  const image = mapConfig(output).resolvedImageUrls[0]
  assert.equal(image.url, "/z_Assets/world map.jpg")
  assert.equal("sourcePath" in image, false)

  const prefixedOutput = prefixMapAssetUrls(
    mapHtml("/timescape-site/z_Assets/world map.jpg", {
      sourcePath: "C:\\vault\\z_Assets\\world map.jpg",
    }),
    "/timescape-site",
  )
  const prefixedImage = mapConfig(prefixedOutput).resolvedImageUrls[0]
  assert.equal(prefixedImage.url, "/z_Assets/world map.jpg")
  assert.equal("sourcePath" in prefixedImage, false)
})

test("strips sourcePath when basePath is empty and leaves non-matching prefixed URLs unchanged", () => {
  const rootOutput = prefixMapAssetUrls(
    mapHtml("/z_Assets/world.jpg", { sourcePath: "/tmp/vault/world.jpg" }),
    "",
  )
  const rootImage = mapConfig(rootOutput).resolvedImageUrls[0]
  assert.equal(rootImage.url, "/z_Assets/world.jpg")
  assert.equal("sourcePath" in rootImage, false)

  const alreadyPrefixed = mapHtml("/timescape-site/z_Assets/world.jpg")
  assert.equal(prefixMapAssetUrls(alreadyPrefixed, ""), alreadyPrefixed)

  const rootRelative = mapHtml("/z_Assets/world.jpg")
  assert.equal(prefixMapAssetUrls(rootRelative, "/timescape-site"), rootRelative)
})

test("fixMapAssetPaths handles both valueless and valued data-basepath attributes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "timescape-fix-maps-"))
  try {
    const valuelessPath = join(dir, "serve.html")
    const valuedPath = join(dir, "build.html")

    writeFileSync(
      valuelessPath,
      mapHtml("/z_Assets/world.jpg", {
        sourcePath: "C:\\local\\world.jpg",
        bodyAttrs: 'data-slug="map" data-basepath',
      }),
      "utf8",
    )
    writeFileSync(
      valuedPath,
      mapHtml("/z_Assets/world.jpg", {
        sourcePath: "C:\\local\\world.jpg",
        bodyAttrs: 'data-slug="map" data-basepath="/timescape-site"',
      }),
      "utf8",
    )

    const updated = await fixMapAssetPaths(dir)
    assert.equal(updated, 2)

    const serveImg = mapConfig(readFileSync(valuelessPath, "utf8")).resolvedImageUrls[0]
    assert.equal(serveImg.url, "/z_Assets/world.jpg")
    assert.equal("sourcePath" in serveImg, false)

    const buildImg = mapConfig(readFileSync(valuedPath, "utf8")).resolvedImageUrls[0]
    assert.equal(buildImg.url, "/z_Assets/world.jpg")
    assert.equal("sourcePath" in buildImg, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("prefixMapAssetUrls resolves published marker links, strips unpublished links, and normalizes camelCase pins", () => {
  const resolveMarkerHref = buildSlugResolver(
    {
      index: { slug: "index" },
      "campaigns/the-condemned/locations/capital/index": {
        slug: "campaigns/the-condemned/locations/capital/index",
      },
      "campaigns/the-delian-tomb/locations/broadhurst": {
        slug: "campaigns/the-delian-tomb/locations/broadhurst",
      },
      "campaigns/the-delian-tomb/locations/vasloria": {
        slug: "campaigns/the-delian-tomb/locations/vasloria",
      },
      "atlas-of-time/maps/vasloria": { slug: "atlas-of-time/maps/vasloria" },
    },
    "/timescape-site",
  )

  assert.equal(
    slugifyLinkTarget("Campaigns/The Condemned/Locations/Capital/Capital").slugPath,
    "campaigns/the-condemned/locations/capital/index",
  )

  const encodedCfg = JSON.stringify({
    resolvedImageUrls: [{ url: "/z_Assets/Timescape.jpg" }],
  })
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
  const encodedData = JSON.stringify({
    markers: [
      {
        id: "m1",
        iconKey: "pinRed",
        link: "Campaigns/The Condemned/Locations/Capital/Capital",
        tooltip: "Capital",
      },
      {
        id: "m2",
        iconKey: "pinBlue",
        link: "Broadhurst#Harbor",
        tooltip: "Broadhurst",
      },
      {
        id: "m3",
        iconKey: "pinGreen",
        link: "Campaigns/Secret GM Hideout",
        tooltip: "Unpublished Pin",
      },
    ],
    pinSizeOverrides: { pinRed: 40 },
  })
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")

  const html = `<html lang="en"><body data-basepath="/timescape-site"><div data-qz-ttrpg-map-cfg="${encodedCfg}" data-qz-ttrpg-map-data="${encodedData}"></div></body></html>`
  const output = prefixMapAssetUrls(html, "/timescape-site", { resolveMarkerHref })

  const encodedOutData = output.match(/data-qz-ttrpg-map-data="([^"]*)"/)?.[1]
  assert.ok(encodedOutData)
  const outData = JSON.parse(encodedOutData.replace(/&quot;/g, '"').replace(/&amp;/g, "&"))

  assert.equal(outData.markers[0].iconKey, "pin-red")
  assert.equal(
    outData.markers[0].resolvedHref,
    "/timescape-site/campaigns/the-condemned/locations/capital/",
  )
  assert.equal("link" in outData.markers[0], false)

  assert.equal(outData.markers[1].iconKey, "pin-blue")
  assert.equal(
    outData.markers[1].resolvedHref,
    "/timescape-site/campaigns/the-delian-tomb/locations/broadhurst#harbor",
  )

  assert.equal(outData.markers[2].iconKey, "pin-green")
  assert.equal("resolvedHref" in outData.markers[2], false)
  assert.equal("link" in outData.markers[2], false)
  assert.deepEqual(outData.pinSizeOverrides, { "pin-red": 40 })
})
