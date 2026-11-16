import { createHash } from "node:crypto"
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import type { Fs, Stat } from "./fs"
import type { Snapshot } from "./run"
import type { Summary } from "./types"

const at = (dir: string, name: string) => join(/*turbopackIgnore: true*/ dir, name)
const hash = (text: string) => createHash("sha1").update(text).digest("hex").slice(0, 20)

export const defaultCacheDir = () => join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "greendots")

export type CachedSummary = { version: number; summary: Summary; title?: string }
type Index = { mtimes: Record<string, number>; summaries: Record<string, CachedSummary> }

async function du(path: string): Promise<number> {
  let size = 0
  for (const entry of await readdir(path, { withFileTypes: true }).catch(() => [])) {
    const child = at(path, entry.name)
    size += entry.isDirectory() ? await du(child) : ((await stat(child).catch(() => undefined))?.size ?? 0)
  }
  return size
}

export class DiskCache {
  static SAVE_DELAY = 5000
  static TOUCH_EVERY = 60_000
  readonly loaded: Promise<void>
  private index: Index = { mtimes: {}, summaries: {} }
  private runs = new Map<string, { version: number; final: boolean }>()
  private size?: Promise<number>
  private touched = new Map<string, number>()
  private saving?: ReturnType<typeof setTimeout>
  private evicting = Promise.resolve()

  constructor(
    public dir: string,
    public limit: number,
  ) {
    this.loaded = readFile(at(dir, "index.json"), "utf8").then(
      (text) => {
        this.index = { ...this.index, ...JSON.parse(text) }
      },
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") console.error(`Can't read the cache index in ${dir}:`, error)
      },
    )
  }

  mtime = (run: string): number | undefined => this.index.mtimes[run]
  summary = (run: string): CachedSummary | undefined => this.index.summaries[run]
  final = (path: string) => !!this.runs.get(dirname(path))?.final
  usage = () => this.used()

  setMtime(run: string, mtime: number) {
    this.index.mtimes[run] = mtime
    this.saveIndex()
  }

  async snapshot(run: string, version: number): Promise<Snapshot | undefined> {
    let snapshot: Snapshot
    try {
      snapshot = JSON.parse(await readFile(at(this.runDir(run), "run.json"), "utf8"))
    } catch {
      return undefined
    }
    if (snapshot.version !== version) return undefined
    this.runs.set(run, { version, final: snapshot.final })
    this.touch(this.runDir(run))
    return snapshot
  }

  async save(run: string, snapshot: Snapshot, summary: CachedSummary) {
    this.index.summaries[run] = summary
    this.saveIndex()
    if (this.runs.get(run)?.version !== snapshot.version) await rm(this.runDir(run), { recursive: true, force: true })
    this.runs.set(run, { version: snapshot.version, final: snapshot.final })
    await this.write(at(this.runDir(run), "run.json"), JSON.stringify(snapshot), this.runDir(run))
  }

  forget(run: string) {
    this.runs.delete(run)
    delete this.index.summaries[run]
    this.saveIndex()
  }

  chunk = (path: string, size: number, index: number) =>
    readFile(this.file(path, size, String(index))).catch(() => undefined)

  saveChunk = (path: string, size: number, index: number, bytes: Buffer) =>
    this.write(this.file(path, size, String(index)), bytes, this.runDir(dirname(path)))

  stat = (path: string, size: number): Promise<Stat | null | undefined> =>
    readFile(this.file(path, size, "stat"), "utf8").then(JSON.parse, () => undefined)

  saveStat = (path: string, size: number, value: Stat | null) =>
    this.write(this.file(path, size, "stat"), JSON.stringify(value), this.runDir(dirname(path)))

  async clear() {
    await this.evicting
    clearTimeout(this.saving)
    this.saving = undefined
    this.index = { mtimes: {}, summaries: {} }
    this.runs.clear()
    this.touched.clear()
    await rm(join(this.dir, "runs"), { recursive: true, force: true })
    await rm(at(this.dir, "index.json"), { force: true })
    this.size = Promise.resolve(0)
  }

  async flush() {
    if (!this.saving) return
    clearTimeout(this.saving)
    this.saving = undefined
    await this.write(at(this.dir, "index.json"), JSON.stringify(this.index))
  }

  private runDir = (run: string) => at(join(this.dir, "runs"), hash(run))

  private file = (path: string, size: number, name: string) =>
    at(at(this.runDir(dirname(path)), String(size)), `${hash(path)}.${name}`)

  private saveIndex() {
    this.saving ??= setTimeout(() => void this.flush(), DiskCache.SAVE_DELAY)
  }

  private touch(dir: string) {
    const now = Date.now()
    if (now - (this.touched.get(dir) ?? 0) < DiskCache.TOUCH_EVERY) return
    this.touched.set(dir, now)
    utimes(dir, new Date(), new Date()).catch((error) => console.error(`Can't touch ${dir}:`, error))
  }

  private async write(path: string, data: string | Buffer, run?: string) {
    try {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(`${path}.tmp`, data)
      await rename(`${path}.tmp`, path)
    } catch (error) {
      console.error(`Can't cache ${path}:`, error)
      return
    }
    if (!run) return
    this.touch(run)
    this.size = Promise.resolve((await this.used()) + Buffer.byteLength(data))
    if ((await this.size) > this.limit) this.evicting = this.evicting.then(() => this.evict())
  }

  private used() {
    this.size ??= du(join(this.dir, "runs"))
    return this.size
  }

  private async evict() {
    const root = join(this.dir, "runs")
    const names = await readdir(root).catch(() => [])
    const runs = await Promise.all(
      names.map(async (name) => {
        const path = at(root, name)
        return { path, used: (await stat(path).catch(() => undefined))?.mtimeMs ?? 0, size: await du(path) }
      }),
    )
    let size = runs.reduce((total, run) => total + run.size, 0)
    const gone = new Set<string>()
    for (const run of runs.sort((a, b) => a.used - b.used)) {
      if (size <= this.limit * 0.9) break
      await rm(run.path, { recursive: true, force: true })
      gone.add(run.path)
      size -= run.size
    }
    for (const run of this.runs.keys()) if (gone.has(this.runDir(run))) this.runs.delete(run)
    this.size = Promise.resolve(size)
  }
}

export function cachedFs(fs: Fs, cache: DiskCache): Fs {
  const fetching = new Map<string, Promise<Buffer>>()
  const chunk = async (path: string, size: number, index: number) => {
    const cached = await cache.chunk(path, size, index)
    if (cached) return cached
    const key = `${path}\0${size}\0${index}`
    let bytes = fetching.get(key)
    if (!bytes) {
      bytes = fs.read(path, index * size, size).then(async (bytes) => {
        await cache.saveChunk(path, size, index, bytes)
        return bytes
      })
      fetching.set(key, bytes)
      bytes.then(
        () => fetching.delete(key),
        () => fetching.delete(key),
      )
    }
    return bytes
  }
  return {
    get chunk() {
      return fs.chunk
    },
    entries: (dir) => fs.entries(dir),
    stat: async (path) => {
      if (!cache.final(path)) return fs.stat(path)
      const known = await cache.stat(path, fs.chunk)
      if (known !== undefined) return known ?? undefined
      const value = await fs.stat(path)
      await cache.saveStat(path, fs.chunk, value ?? null)
      return value
    },
    read: async (path, offset, length) => {
      if (!cache.final(path)) return fs.read(path, offset, length)
      const size = fs.chunk
      const parts: Buffer[] = []
      for (let index = Math.floor(offset / size); index * size < offset + length; index++) {
        const bytes = await chunk(path, size, index)
        parts.push(bytes)
        if (bytes.length < size) break
      }
      const start = offset % size
      return Buffer.concat(parts).subarray(start, start + length)
    },
  }
}
