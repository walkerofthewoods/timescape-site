import { remapPublishedLink } from "./markdown.mjs"
import { normalizeReference } from "./utils.mjs"

export const GM_LAYER_PATTERN = /(?:^|[-_\s])gm(?:[-_\s]|$)/i

/**
 * Normalize Zoom Map camelCase icon keys (e.g. `pinRed`) to kebab-case (`pin-red`).
 */
export function normalizeMapIconKey(key) {
  if (typeof key !== "string" || !key) return key
  if (/^pin[A-Z]/.test(key)) {
    return key.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase()
  }
  return key
}

/**
 * Return true when a Zoom Map layer is hidden (`visible: false`) or named as a GM layer.
 */
export function isHiddenOrGmLayer(layer) {
  if (!layer || typeof layer !== "object") return false
  if (layer.visible === false) return true
  const id = String(layer.id ?? "")
  const name = String(layer.name ?? "")
  return GM_LAYER_PATTERN.test(id) || GM_LAYER_PATTERN.test(name)
}

/**
 * Strip hidden/GM layers, markers, drawings, overlays, and `secondScreen` state
 * from Zoom Map marker JSON before publishing to player-facing content.
 */
export function sanitizeMarkerDataForPlayers(
  markerData,
  { pathRemap = null, playerFacingDirName } = {},
) {
  if (!markerData || typeof markerData !== "object" || Array.isArray(markerData)) {
    return markerData
  }

  const sanitized = { ...markerData }
  delete sanitized.secondScreen

  const hiddenMarkerLayers = new Set()
  if (Array.isArray(markerData.layers)) {
    sanitized.layers = markerData.layers.filter((layer) => {
      if (isHiddenOrGmLayer(layer)) {
        if (layer?.id != null) hiddenMarkerLayers.add(String(layer.id))
        return false
      }
      return true
    })
  }

  if (Array.isArray(markerData.markers)) {
    sanitized.markers = markerData.markers
      .filter((marker) => {
        if (!marker || typeof marker !== "object") return false
        const layerId = String(marker.layer ?? "")
        return !hiddenMarkerLayers.has(layerId) && !GM_LAYER_PATTERN.test(layerId)
      })
      .map((marker) => {
        let updated = marker
        if (typeof marker.iconKey === "string") {
          const normalizedIcon = normalizeMapIconKey(marker.iconKey)
          if (normalizedIcon !== marker.iconKey) {
            updated = { ...updated, iconKey: normalizedIcon }
          }
        }
        if (pathRemap && typeof marker.link === "string") {
          const remappedLink = remapPublishedLink(marker.link, {
            playerFacingDirName,
            pathRemap,
          })
          if (remappedLink !== marker.link) {
            updated =
              updated === marker
                ? { ...marker, link: remappedLink }
                : { ...updated, link: remappedLink }
          }
        }
        return updated
      })
  }

  if (markerData.pinSizeOverrides && typeof markerData.pinSizeOverrides === "object") {
    const normalizedOverrides = {}
    for (const [key, value] of Object.entries(markerData.pinSizeOverrides)) {
      normalizedOverrides[normalizeMapIconKey(key)] = value
    }
    sanitized.pinSizeOverrides = normalizedOverrides
  }

  const hiddenDrawLayers = new Set()
  if (Array.isArray(markerData.drawLayers)) {
    sanitized.drawLayers = markerData.drawLayers.filter((layer) => {
      if (isHiddenOrGmLayer(layer)) {
        if (layer?.id != null) hiddenDrawLayers.add(String(layer.id))
        return false
      }
      return true
    })
  }

  if (Array.isArray(markerData.drawings)) {
    sanitized.drawings = markerData.drawings.filter((drawing) => {
      if (!drawing || typeof drawing !== "object") return false
      if (drawing.visible === false) return false
      const layerId = String(drawing.layerId ?? "")
      return !hiddenDrawLayers.has(layerId) && !GM_LAYER_PATTERN.test(layerId)
    })
  }

  for (const key of ["textLayers", "grids", "overlays"]) {
    if (Array.isArray(markerData[key])) {
      sanitized[key] = markerData[key].filter((entry) => !isHiddenOrGmLayer(entry))
    }
  }

  return sanitized
}

/**
 * Extract normalized asset references from parsed Zoom Map data JSON.
 */
export function extractMarkerDataAssetRefs(data) {
  const refs = []
  if (!data || typeof data !== "object") return refs

  if (Array.isArray(data.bases)) {
    for (const base of data.bases) {
      const path = typeof base === "string" ? base : base?.path
      const normalized = normalizeReference(path)
      if (normalized) refs.push(normalized)
    }
  }

  if (Array.isArray(data.overlays)) {
    for (const overlay of data.overlays) {
      const path = typeof overlay === "string" ? overlay : overlay?.path
      const normalized = normalizeReference(path)
      if (normalized) refs.push(normalized)
    }
  }

  if (Array.isArray(data.markers)) {
    for (const marker of data.markers) {
      const normalized = normalizeReference(marker?.stickerPath)
      if (normalized) refs.push(normalized)
    }
  }

  return refs
}

/**
 * Extract asset references embedded in inline `ZOOMMAP-DATA` blocks within Markdown.
 */
export function extractInlineZoommapData(sourceMarkdown, mapId) {
  if (!mapId) return []
  const header = `ZOOMMAP-DATA id=${mapId}`
  const footer = "/ZOOMMAP-DATA"
  const headerIdx = sourceMarkdown.indexOf(header)
  if (headerIdx < 0) return []
  const lineEnd = sourceMarkdown.indexOf("\n", headerIdx)
  if (lineEnd < 0) return []
  const footerIdx = sourceMarkdown.indexOf(footer, lineEnd + 1)
  if (footerIdx < 0) return []
  const rawJson = sourceMarkdown.slice(lineEnd + 1, footerIdx).trim()
  if (!rawJson) return []

  try {
    return extractMarkerDataAssetRefs(JSON.parse(rawJson))
  } catch {
    return []
  }
}
