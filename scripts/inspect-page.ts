import { createReadStream, existsSync, statSync } from "node:fs"
import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { extname, join, relative, resolve, sep } from "node:path"
import { chromium } from "@playwright/test"
import { getSiteBasePath } from "./site-paths.mjs"

const CONTENT_TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
}

interface CliOptions {
  route: string
  selector?: string
  mobile: boolean
  index: number
  outputDir: string
  maxHtmlChars: number
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    route: "./",
    mobile: false,
    index: 0,
    outputDir: resolve("public"),
    maxHtmlChars: 1200,
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--mobile") {
      opts.mobile = true
    } else if (arg === "--selector" && argv[i + 1]) {
      opts.selector = argv[++i]
    } else if (arg === "--index" && argv[i + 1]) {
      opts.index = Math.max(0, Number.parseInt(argv[++i], 10) || 0)
    } else if (arg === "--dir" && argv[i + 1]) {
      opts.outputDir = resolve(argv[++i])
    } else if (arg === "--max-html" && argv[i + 1]) {
      opts.maxHtmlChars = Math.max(200, Number.parseInt(argv[++i], 10) || 1200)
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: npm run inspect -- [route] [--selector <css>] [--mobile] [--index <n>] [--dir <public>]",
      )
      process.exit(0)
    } else if (!arg.startsWith("--")) {
      opts.route = arg.replace(/^\/+/, "") || "./"
    }
  }

  return opts
}

function findStaticFile(outputDir: string, pathname: string): string | undefined {
  let decodedPath: string
  try {
    decodedPath = decodeURIComponent(pathname)
  } catch {
    return undefined
  }

  const target = resolve(outputDir, `.${decodedPath}`)
  const rel = relative(outputDir, target)
  if (rel.startsWith(`..${sep}`) || rel === "..") return undefined

  const candidates = decodedPath.endsWith("/")
    ? [join(target, "index.html")]
    : [target, `${target}.html`, join(target, "index.html")]

  return candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile())
}

function startStaticServer(
  outputDir: string,
  basePath: string,
): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolvePromise, reject) => {
    const server = createServer((req, res) => {
      let pathname: string
      try {
        pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname
      } catch {
        res.writeHead(400).end("Bad request")
        return
      }

      if (basePath) {
        if (pathname === basePath) pathname = "/"
        else if (pathname.startsWith(`${basePath}/`)) pathname = pathname.slice(basePath.length)
        else {
          res.writeHead(404).end("Not found")
          return
        }
      }

      const filePath = findStaticFile(outputDir, pathname)
      if (!filePath) {
        res.writeHead(404).end("Not found")
        return
      }

      res.writeHead(200, {
        "cache-control": "no-store",
        "content-type": CONTENT_TYPES[extname(filePath)] ?? "application/octet-stream",
      })
      createReadStream(filePath).pipe(res)
    })

    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo
      resolvePromise({ server, baseUrl: `http://127.0.0.1:${port}${basePath}/` })
    })
  })
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (!existsSync(resolve(opts.outputDir, "index.html"))) {
    console.error(`No built site found at ${opts.outputDir}. Run "npm run build" first.`)
    process.exit(1)
  }

  const basePath = getSiteBasePath()
  const { server, baseUrl } = await startStaticServer(opts.outputDir, basePath)
  const browser = await chromium.launch({ headless: true })

  try {
    const viewport = opts.mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 }
    const context = await browser.newContext({ viewport })
    const page = await context.newPage()

    const pageErrors: string[] = []
    const failedResponses: string[] = []
    const baseOrigin = new URL(baseUrl).origin

    await page.route("https://**/*", (route) => route.abort())
    page.on("pageerror", (err) => pageErrors.push(err.message))
    page.on("response", (res) => {
      if (res.url().startsWith(baseOrigin) && res.status() >= 400) {
        failedResponses.push(`${res.status()} ${res.url()}`)
      }
    })

    const targetUrl = new URL(opts.route, baseUrl).toString()
    const response = await page.goto(targetUrl, { waitUntil: "networkidle" })

    const report = await page.evaluate(
      ({ selector, index, maxHtmlChars }) => {
        const docEl = document.documentElement
        const vw = docEl.clientWidth

        const overflowers: Array<{
          el: string
          right: number
          width: number
          scrollWidth: number
          clientWidth: number
        }> = []

        for (const el of Array.from(document.querySelectorAll("body *"))) {
          const rect = el.getBoundingClientRect()
          if (rect.width === 0 && rect.height === 0) continue
          const exceedsViewport = rect.right > vw + 1
          const cs = getComputedStyle(el)
          const internalOverflow =
            el.scrollWidth > el.clientWidth + 1 &&
            cs.overflowX !== "hidden" &&
            cs.overflowX !== "clip"
          if (exceedsViewport || internalOverflow) {
            const id = el.id ? `#${el.id}` : ""
            const cls =
              typeof el.className === "string" && el.className.trim()
                ? `.${el.className.trim().split(/\s+/).slice(0, 4).join(".")}`
                : ""
            overflowers.push({
              el: `${el.tagName.toLowerCase()}${id}${cls}`,
              right: Math.round(rect.right * 10) / 10,
              width: Math.round(rect.width * 10) / 10,
              scrollWidth: el.scrollWidth,
              clientWidth: el.clientWidth,
            })
            if (overflowers.length >= 8) break
          }
        }

        let targetInfo: Record<string, unknown> | null = null
        if (selector) {
          const matches = Array.from(document.querySelectorAll(selector))
          const el = matches[index]
          if (!el) {
            targetInfo = { selector, matchCount: matches.length, found: false }
          } else {
            const rect = el.getBoundingClientRect()
            const cs = getComputedStyle(el)
            const ancestors: Array<Record<string, string>> = []
            let parent = el.parentElement
            while (parent && ancestors.length < 6) {
              const pcs = getComputedStyle(parent)
              if (
                pcs.position !== "static" ||
                pcs.zIndex !== "auto" ||
                pcs.isolation !== "auto" ||
                pcs.overflow !== "visible" ||
                pcs.overflowX !== "visible"
              ) {
                const pid = parent.id ? `#${parent.id}` : ""
                const pcls =
                  typeof parent.className === "string" && parent.className.trim()
                    ? `.${parent.className.trim().split(/\s+/).slice(0, 4).join(".")}`
                    : ""
                ancestors.push({
                  el: `${parent.tagName.toLowerCase()}${pid}${pcls}`,
                  position: pcs.position,
                  zIndex: pcs.zIndex,
                  isolation: pcs.isolation,
                  overflow: `${pcs.overflowX}/${pcs.overflowY}`,
                })
              }
              parent = parent.parentElement
            }

            const elId = el.id ? `#${el.id}` : ""
            const elCls =
              typeof el.className === "string" && el.className.trim()
                ? `.${el.className.trim().split(/\s+/).slice(0, 4).join(".")}`
                : ""
            const rawHtml = el.outerHTML.replace(/\s+/g, " ").trim()
            targetInfo = {
              selector,
              matchCount: matches.length,
              index,
              element: `${el.tagName.toLowerCase()}${elId}${elCls}`,
              rect: {
                x: Math.round(rect.x * 10) / 10,
                y: Math.round(rect.y * 10) / 10,
                width: Math.round(rect.width * 10) / 10,
                height: Math.round(rect.height * 10) / 10,
                right: Math.round(rect.right * 10) / 10,
                bottom: Math.round(rect.bottom * 10) / 10,
              },
              styles: {
                display: cs.display,
                position: cs.position,
                zIndex: cs.zIndex,
                isolation: cs.isolation,
                overflow: `${cs.overflowX}/${cs.overflowY}`,
                margin: cs.margin,
                padding: cs.padding,
                boxSizing: cs.boxSizing,
                width: cs.width,
                height: cs.height,
                visibility: cs.visibility,
                opacity: cs.opacity,
              },
              stackingAncestors: ancestors,
              html:
                rawHtml.length > maxHtmlChars
                  ? `${rawHtml.slice(0, maxHtmlChars)}... [truncated ${rawHtml.length - maxHtmlChars} chars]`
                  : rawHtml,
            }
          }
        }

        return {
          title: document.title,
          h1: document.querySelector("h1")?.textContent?.trim() ?? null,
          viewport: {
            width: window.innerWidth,
            height: window.innerHeight,
            clientWidth: vw,
            scrollWidth: docEl.scrollWidth,
            horizontalOverflow: docEl.scrollWidth > vw,
          },
          overflowers,
          target: targetInfo,
        }
      },
      { selector: opts.selector, index: opts.index, maxHtmlChars: opts.maxHtmlChars },
    )

    console.log(
      JSON.stringify(
        {
          route: opts.route,
          status: response?.status() ?? null,
          mode: opts.mobile ? "mobile" : "desktop",
          pageErrors,
          failedResponses,
          ...report,
        },
        null,
        2,
      ),
    )
  } finally {
    await browser.close()
    await new Promise<void>((res) => server.close(() => res()))
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})
