import { readdirSync, readFileSync } from "node:fs"
import { extname, relative, resolve, sep } from "node:path"
import { expect, test } from "@playwright/test"

function discoverMapRoutes(outputDir = resolve("public")) {
  const routes = []

  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = resolve(dir, entry.name)
      if (entry.isDirectory()) {
        walk(fullPath)
      } else if (entry.isFile() && extname(entry.name) === ".html") {
        const html = readFileSync(fullPath, "utf8")
        if (!html.includes("data-qz-ttrpg-map-cfg=")) continue
        const rel = relative(outputDir, fullPath).split(sep).join("/")
        if (rel === "index.html") routes.push("./")
        else if (rel.endsWith("/index.html")) routes.push(rel.slice(0, -"index.html".length))
        else routes.push(rel.slice(0, -".html".length))
      }
    }
  }

  walk(outputDir)
  return routes.sort()
}

async function trackPageHealth(page, baseURL) {
  const baseOrigin = new URL(baseURL).origin
  const pageErrors = []
  const failedResponses = []

  await page.route("https://**/*", (route) => route.abort())

  page.on("pageerror", (error) => {
    pageErrors.push(error.message)
  })

  page.on("response", (response) => {
    const url = response.url()
    if (url.startsWith(baseOrigin) && response.status() >= 400) {
      failedResponses.push(`${response.status()} ${url}`)
    }
  })

  return {
    assertClean() {
      expect(pageErrors, "unexpected page errors").toEqual([])
      expect(failedResponses, "unexpected failed local HTTP responses").toEqual([])
    },
  }
}

async function assertToolbarAligned(page) {
  const searchButton = page.locator(".search-button")
  const darkmodeButton = page.locator("button.darkmode")
  const darkmodeIcon = darkmodeButton.locator("svg:visible")

  await expect(searchButton).toBeVisible()
  await expect(darkmodeButton).toBeVisible()
  await expect(darkmodeIcon).toHaveCount(1)

  const searchBox = await searchButton.boundingBox()
  const darkmodeBox = await darkmodeButton.boundingBox()
  const iconBox = await darkmodeIcon.boundingBox()

  expect(searchBox).not.toBeNull()
  expect(darkmodeBox).not.toBeNull()
  expect(iconBox).not.toBeNull()

  expect(Math.abs(searchBox.y - darkmodeBox.y)).toBeLessThanOrEqual(1)
  expect(Math.abs(searchBox.height - darkmodeBox.height)).toBeLessThanOrEqual(1)

  const buttonCenterX = darkmodeBox.x + darkmodeBox.width / 2
  const buttonCenterY = darkmodeBox.y + darkmodeBox.height / 2
  const iconCenterX = iconBox.x + iconBox.width / 2
  const iconCenterY = iconBox.y + iconBox.height / 2

  expect(Math.abs(iconCenterX - buttonCenterX)).toBeLessThanOrEqual(1)
  expect(Math.abs(iconCenterY - buttonCenterY)).toBeLessThanOrEqual(1)
}

test("homepage, explorer sidebar, and SPA navigation work without errors", async ({
  page,
  baseURL,
}) => {
  const health = await trackPageHealth(page, baseURL)
  const response = await page.goto("./", { waitUntil: "domcontentloaded" })

  expect(response?.status()).toBe(200)
  await expect(page.locator("h1.article-title")).toHaveText("The Timescape")
  await expect(page.locator("article a.broken")).toHaveCount(0)
  await expect(page.locator(".explorer button.desktop-explorer")).toBeHidden()
  await expect(page.locator(".giscus")).toHaveCount(0)
  await assertToolbarAligned(page)

  const firstFolderButton = page.locator(".explorer-ul .folder-button").first()
  await expect(firstFolderButton).toBeVisible()
  const firstFolderOuter = page.locator(".explorer-ul .folder-outer").first()
  await firstFolderButton.click()
  await expect(firstFolderOuter).toHaveClass(/\bopen\b/)
  await expect(page.locator("h1.article-title")).toHaveText("The Timescape")

  const recentNotes = page.locator(".recent-notes")
  await expect(recentNotes).toBeVisible()
  const firstRecentLink = recentNotes.locator(".recent-li a.internal").first()
  await expect(firstRecentLink).toBeVisible()
  const firstRecentTitle = (await firstRecentLink.innerText()).trim()
  await firstRecentLink.click()

  await expect(page.locator("h1.article-title")).toHaveText(firstRecentTitle)
  await expect(page.locator(".recent-notes")).toHaveCount(0)
  const giscus = page.locator(".giscus")
  await expect(giscus).toHaveCount(1)
  await expect(giscus).toHaveAttribute("data-repo", "walkerofthewoods/timescape-site")
  await expect(giscus).toHaveAttribute("data-category", "Comments")
  await expect(giscus).toHaveAttribute("data-theme-url", "https://giscus.app/themes")
  health.assertClean()
})

test("client-side search finds and navigates to a page", async ({ page, baseURL }) => {
  const health = await trackPageHealth(page, baseURL)
  await page.goto("./", { waitUntil: "domcontentloaded" })

  await page.locator(".search-button").click()
  await expect(page.locator(".search-container")).toHaveClass(/\bactive\b/)

  const searchInput = page.locator("input.search-bar")
  await searchInput.fill("Vorona")

  const result = page
    .locator(".results-container .result-card", { hasText: "House Vorona" })
    .first()
  await expect(result).toBeVisible()
  await result.click()

  await expect(page.locator("h1.article-title")).toHaveText("House Vorona")
  health.assertClean()
})

test("representative interactive map loads image and renders cleanly", async ({
  page,
  baseURL,
}) => {
  const mapRoutes = discoverMapRoutes()
  expect(mapRoutes.length, "expected at least one built map page").toBeGreaterThan(0)
  const targetRoute =
    mapRoutes.find((route) => route === "atlas-of-time/maps/vasloria") ?? mapRoutes[0]

  const health = await trackPageHealth(page, baseURL)
  const imageResponsePromise = page.waitForResponse(
    (response) =>
      /\.(?:jpe?g|png|webp|avif|gif|svg)(?:$|\?)/i.test(new URL(response.url()).pathname) &&
      response.url().includes("/z_Assets/"),
  )

  await page.goto(targetRoute, { waitUntil: "domcontentloaded" })

  const imageResponse = await imageResponsePromise
  expect(imageResponse.status(), targetRoute).toBe(200)

  const mapRoot = page.locator(".ttrpg-map-root").first()
  await expect(mapRoot).toBeVisible()

  const mapImage = mapRoot.locator("img.zm-image")
  await expect(mapImage).toBeVisible()
  await expect
    .poll(() => mapImage.evaluate((img) => img.complete && img.naturalWidth > 0))
    .toBe(true)

  await expect(page.locator(".ttrpg-map-error")).toHaveCount(0)
  await expect(mapRoot.locator(".zm-hud__panel")).toBeHidden()
  await expect(page.locator(".sidebar.right")).toBeHidden()
  const bounds = await mapRoot.boundingBox()
  const viewport = await page.evaluate(() => ({
    width: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
    height: window.innerHeight,
  }))
  expect(bounds).not.toBeNull()
  expect(viewport.scrollWidth).toBeLessThanOrEqual(viewport.width)
  expect(bounds.width).toBeGreaterThanOrEqual(900)
  expect(bounds.height).toBeGreaterThanOrEqual(580)
  health.assertClean()
})

test("Vasloria map fits a mobile viewport", async ({ page, baseURL }) => {
  const health = await trackPageHealth(page, baseURL)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("atlas-of-time/maps/vasloria", { waitUntil: "domcontentloaded" })
  await assertToolbarAligned(page)

  const map = page.locator(".ttrpg-map-root")
  await expect(map).toBeVisible()
  const mapImage = map.locator("img.zm-image")
  await expect
    .poll(() => mapImage.evaluate((img) => img.complete && img.naturalWidth > 0))
    .toBe(true)
  await expect(page.locator(".ttrpg-map-error")).toHaveCount(0)

  const bounds = await map.boundingBox()
  const viewport = await page.evaluate(() => ({
    height: window.innerHeight,
    width: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }))

  expect(bounds).not.toBeNull()
  expect(bounds.width).toBeLessThanOrEqual(viewport.width)
  expect(viewport.scrollWidth).toBeLessThanOrEqual(viewport.width)
  expect(bounds.height).toBeGreaterThanOrEqual(viewport.height * 0.7)

  const resetButton = map.locator(".zm-hud__button")
  const mobileSidebar = page.locator(".sidebar.left")
  await expect(resetButton).toBeVisible()
  const btnBox = await resetButton.boundingBox()
  const sidebarBox = await mobileSidebar.boundingBox()
  expect(btnBox).not.toBeNull()
  expect(sidebarBox).not.toBeNull()

  const scrollDelta = btnBox.y + btnBox.height / 2 - (sidebarBox.y + sidebarBox.height / 2)
  await page.evaluate((delta) => {
    const body = document.querySelector("#quartz-body")
    const neededPadding = Math.max(
      0,
      Math.ceil(delta - (document.documentElement.scrollHeight - window.innerHeight)) + 64,
    )
    if (body && neededPadding > 0) {
      body.style.paddingBottom = `${neededPadding}px`
    }
    window.scrollBy({ top: delta, left: 0, behavior: "instant" })
  }, scrollDelta)
  const overlappedBox = await resetButton.boundingBox()
  const stickySidebarBox = await mobileSidebar.boundingBox()
  expect(overlappedBox).not.toBeNull()
  expect(stickySidebarBox).not.toBeNull()
  const probeX = overlappedBox.x + overlappedBox.width / 2
  const probeY = overlappedBox.y + overlappedBox.height / 2
  expect(probeY).toBeGreaterThanOrEqual(stickySidebarBox.y)
  expect(probeY).toBeLessThanOrEqual(stickySidebarBox.y + stickySidebarBox.height)
  const hitInSidebar = await page.evaluate(
    ({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest(".sidebar.left")),
    { x: probeX, y: probeY },
  )
  expect(hitInSidebar).toBe(true)

  health.assertClean()
})

test("map pins show note hover popovers and navigate on click", async ({ page, baseURL }) => {
  const health = await trackPageHealth(page, baseURL)
  await page.goto("atlas-of-time/maps/timescape-realms", { waitUntil: "domcontentloaded" })

  const mapRoot = page.locator(".ttrpg-map-root").first()
  await expect(mapRoot).toBeVisible()

  const mapImage = mapRoot.locator("img.zm-image")
  await expect
    .poll(() => mapImage.evaluate((img) => img.complete && img.naturalWidth > 0))
    .toBe(true)

  const rawMapData = await mapRoot.getAttribute("data-qz-ttrpg-map-data")
  expect(rawMapData).not.toBeNull()
  expect(rawMapData).not.toContain("gm-only")

  const pinLinks = mapRoot.locator("a.zm-marker-link[href]")
  await expect.poll(() => pinLinks.count()).toBeGreaterThanOrEqual(2)

  const capitalPin = mapRoot.locator('a.zm-marker-link[href*="locations/capital"]')
  await expect(capitalPin).toBeVisible()
  await capitalPin.hover()

  const popover = page.locator(".popover.active-popover")
  await expect(popover).toBeVisible()
  await expect(popover).toContainText("Capital")

  await capitalPin.click()
  await expect(page.locator("h1.article-title")).toHaveText("Capital")
  await expect(page.locator(".popover.active-popover")).toHaveCount(0)
  health.assertClean()
})

test("session journal infobox table renders resolved values without horizontal overflow", async ({
  page,
  baseURL,
}) => {
  const health = await trackPageHealth(page, baseURL)
  await page.goto("campaigns/the-condemned/session-journals/2026-12-01", {
    waitUntil: "domcontentloaded",
  })

  const infobox = page.locator('.callout[data-callout="infobox"]').first()
  await expect(infobox).toBeVisible()
  await expect(infobox.locator(".callout-title").first()).toBeHidden()
  await expect(infobox.locator("h6").first()).toBeVisible()
  await expect(infobox.locator("h6").first()).toContainText("Session Ledger")
  await expect(infobox.locator("thead").first()).toBeHidden()

  const tableContainer = infobox.locator(".table-container").first()
  await expect(tableContainer).toBeVisible()
  await expect(tableContainer).toContainText("Day 1 - Dusk")

  const articleText = await page.locator("article").innerText()
  expect(articleText).not.toContain("INPUT[")
  expect(articleText).not.toContain("=this.")

  const overflow = await tableContainer.evaluate((el) => ({
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }))
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth)
  health.assertClean()
})

test("session journals sort newest first with Prologue at the bottom in explorer and folder page", async ({
  page,
  baseURL,
}) => {
  const health = await trackPageHealth(page, baseURL)
  await page.goto("campaigns/the-condemned/session-journals/", {
    waitUntil: "domcontentloaded",
  })

  const explorerLinks = page.locator(
    '[data-folderpath="campaigns/the-condemned/session-journals/index"] + .folder-outer a.nav-file-title',
  )
  await expect.poll(() => explorerLinks.count()).toBeGreaterThanOrEqual(2)
  const explorerTitles = (await explorerLinks.allInnerTexts()).map((text) => text.trim())

  const folderLinks = page.locator("ul.section-ul li.section-li .desc a.internal")
  await expect.poll(() => folderLinks.count()).toBeGreaterThanOrEqual(2)
  const folderTitles = (await folderLinks.allInnerTexts()).map((text) => text.trim())

  const dateRe = /^(\d{4}-\d{2}-\d{2})(?:$|[\s_-])/
  const prologueRe = /^prologue(?:$|[\s_-])/i

  for (const titles of [explorerTitles, folderTitles]) {
    expect(titles.length).toBeGreaterThanOrEqual(2)

    let seenNonDated = false
    let prevDate = null
    for (const title of titles) {
      const match = title.match(dateRe)
      if (match) {
        expect(
          seenNonDated,
          `dated journal "${title}" should appear before non-dated entries`,
        ).toBe(false)
        if (prevDate !== null) {
          expect(
            prevDate.localeCompare(match[1]),
            `expected "${prevDate}" to appear before or equal to "${match[1]}"`,
          ).toBeGreaterThanOrEqual(0)
        }
        prevDate = match[1]
      } else {
        seenNonDated = true
      }
    }

    const prologueIndex = titles.findIndex((title) => prologueRe.test(title))
    if (prologueIndex !== -1) {
      expect(prologueIndex, `expected Prologue last in ${JSON.stringify(titles)}`).toBe(
        titles.length - 1,
      )
    }
  }

  expect(explorerTitles).toEqual(folderTitles)
  health.assertClean()
})

test("session journals render previous/next navigation above comments and navigate chronologically", async ({
  page,
  baseURL,
}) => {
  const health = await trackPageHealth(page, baseURL)
  await page.goto("campaigns/the-condemned/session-journals/", {
    waitUntil: "domcontentloaded",
  })

  await expect(page.locator("nav.session-journal-nav")).toHaveCount(0)

  const folderLinks = page.locator("ul.section-ul li.section-li .desc a.internal")
  await expect.poll(() => folderLinks.count()).toBeGreaterThanOrEqual(3)
  const newestFirst = await folderLinks.evaluateAll((els) =>
    els.map((el) => ({
      title: (el.textContent ?? "").trim(),
      url: new URL(el.getAttribute("href") ?? "", document.baseURI).href,
    })),
  )
  const chronological = [...newestFirst].reverse()

  await page.goto(chronological[0].url, { waitUntil: "domcontentloaded" })
  const nav = page.locator(".page-footer nav.session-journal-nav")
  await expect(nav).toBeVisible()

  const navPrecedesComments = await page.evaluate(() => {
    const navEl = document.querySelector(".page-footer nav.session-journal-nav")
    const commentsEl = document.querySelector(".giscus")
    if (!navEl || !commentsEl) return false
    return Boolean(navEl.compareDocumentPosition(commentsEl) & Node.DOCUMENT_POSITION_FOLLOWING)
  })
  expect(navPrecedesComments).toBe(true)

  await expect(nav.locator("a.session-journal-nav__link--prev")).toHaveCount(0)
  const firstNext = nav.locator("a.session-journal-nav__link--next")
  await expect(firstNext).toBeVisible()
  await expect(firstNext).toContainText(chronological[1].title)

  await firstNext.click()
  await expect(page.locator("h1.article-title")).toHaveText(chronological[1].title)
  await expect(nav.locator("a.session-journal-nav__link--prev")).toContainText(
    chronological[0].title,
  )
  await expect(nav.locator("a.session-journal-nav__link--next")).toContainText(
    chronological[2].title,
  )

  await page.goto(chronological[chronological.length - 1].url, {
    waitUntil: "domcontentloaded",
  })
  await expect(nav.locator("a.session-journal-nav__link--prev")).toContainText(
    chronological[chronological.length - 2].title,
  )
  await expect(nav.locator("a.session-journal-nav__link--next")).toHaveCount(0)

  await page.goto("./", { waitUntil: "domcontentloaded" })
  await expect(page.locator("nav.session-journal-nav")).toHaveCount(0)

  const nonJournalResponse = await page.goto(
    "campaigns/the-condemned/locations/capital/the-cauldron",
    { waitUntil: "domcontentloaded" },
  )
  expect(nonJournalResponse?.status()).toBe(200)
  await expect(page.locator("nav.session-journal-nav")).toHaveCount(0)

  health.assertClean()
})
