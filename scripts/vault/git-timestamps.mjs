import { spawnSync } from "node:child_process"

/**
 * Collect git last-commit timestamps and dirty working-tree paths under `playerFacingDirName`
 * so clean synced pages keep stable `modified` dates across fresh clones and rebuilds.
 */
export function readVaultGitTimestamps(vaultDirectory, playerFacingDirName) {
  const commitTimes = new Map()
  const dirtyPaths = new Set()

  const inside = spawnSync("git", ["-C", vaultDirectory, "rev-parse", "--is-inside-work-tree"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  })
  if (inside.status !== 0 || inside.stdout.trim() !== "true") {
    return { commitTimes, dirtyPaths }
  }

  const statusResult = spawnSync(
    "git",
    ["-C", vaultDirectory, "status", "--porcelain", "-uall", "-z", "--", playerFacingDirName],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  )
  if (statusResult.status === 0 && statusResult.stdout) {
    const tokens = statusResult.stdout.split("\0")
    for (let i = 0; i < tokens.length; i++) {
      const entry = tokens[i]
      if (!entry || entry.length < 4) continue
      const xy = entry.slice(0, 2)
      const filePath = entry.slice(3).replaceAll("\\", "/")
      if (filePath) dirtyPaths.add(filePath)
      if (xy.includes("R") || xy.includes("C")) {
        const oldPath = tokens[++i]?.replaceAll("\\", "/")
        if (oldPath) dirtyPaths.add(oldPath)
      }
    }
  }

  const logResult = spawnSync(
    "git",
    [
      "-c",
      "core.quotepath=false",
      "-C",
      vaultDirectory,
      "log",
      "--format=__COMMIT__%ct",
      "--name-only",
      "-z",
      "--",
      playerFacingDirName,
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  )
  if (logResult.status === 0 && logResult.stdout) {
    let currentTimeMs
    for (const token of logResult.stdout.split("\0")) {
      if (!token) continue
      for (const rawLine of token.split(/\r?\n/)) {
        const line = rawLine.trim()
        if (!line) continue
        if (line.startsWith("__COMMIT__")) {
          const seconds = Number(line.slice("__COMMIT__".length))
          currentTimeMs = Number.isFinite(seconds) ? seconds * 1000 : undefined
        } else if (currentTimeMs !== undefined) {
          const filePath = line.replaceAll("\\", "/")
          if (!commitTimes.has(filePath)) {
            commitTimes.set(filePath, currentTimeMs)
          }
        }
      }
    }
  }

  return { commitTimes, dirtyPaths }
}
