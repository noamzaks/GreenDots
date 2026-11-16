import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import * as z from "zod"

const seconds = (value: number, description: string) =>
  z.number().positive().default(value).describe(`${description} (seconds)`)
const count = (minimum: number, value: number, description: string) =>
  z.number().int().min(minimum).default(value).describe(description)

export const Config = z.object({
  sources: z
    .array(z.object({ name: z.string().regex(/^[\w-]+$/, "letters, digits, - and _ only"), path: z.string().min(1) }))
    .default([]),
  synced: z.array(z.string()).default([]),
  server: z
    .object({
      host: z.string().default("127.0.0.1").describe("Host, 0.0.0.0 to share it (on restart)"),
      port: z.number().int().default(3000).describe("Port (on restart)"),
    })
    .prefault({}),
  polling: z
    .object({
      run: seconds(1, "Check changing runs every"),
      slowRun: seconds(60, "Check quiet runs every"),
      slowAfter: seconds(600, "A run is quiet after no changes for"),
      stopAfter: seconds(3600, "Stop checking a run after no changes for"),
      list: seconds(10, "List viewed, synced or running projects every"),
      browse: seconds(300, "List other projects every"),
      recentRuns: count(0, 5, "Latest runs synced per project"),
    })
    .prefault({}),
  filesystem: z
    .object({
      concurrency: count(1, 8, "Operations at a time"),
      rate: z.number().min(0).default(20).describe("Background operations a second (0: no limit)"),
      timeout: seconds(30, "Give up on an operation after"),
      chunk: count(64, 1024, "Read files in pieces of (KB)"),
    })
    .prefault({}),
  cache: z
    .object({
      dir: z.string().default("").describe("Cache directory, ~/.cache/greendots if empty (on restart)"),
      size: count(16, 2048, "Cache size (MB)"),
    })
    .prefault({}),
  logs: z.object({ window: count(16, 256, "Read logs in pieces of (KB)") }).prefault({}),
  activity: count(100, 5000, "Activity entries kept"),
})
export type Config = z.infer<typeof Config>

export const configSchema = () => z.toJSONSchema(Config, { io: "input" })

export const configPath = () =>
  process.env.GREENDOTS_CONFIG ??
  join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "greendots", "config.json")

export function loadConfig(path = configPath()): Config {
  let raw: unknown = {}
  try {
    raw = JSON.parse(readFileSync(/*turbopackIgnore: true*/ path, "utf8"))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error(`Can't read ${path}:`, error)
  }
  const parsed = Config.safeParse(raw)
  if (parsed.success) return parsed.data
  console.error(`Invalid ${path}, using defaults:`, parsed.error.message)
  return Config.parse({})
}

export function saveConfig(config: Config, path = configPath()) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(`${path}.tmp`, `${JSON.stringify(config, null, 2)}\n`)
  renameSync(`${path}.tmp`, path)
}
