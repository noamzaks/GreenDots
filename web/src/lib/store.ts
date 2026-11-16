import { join, resolve, sep } from "node:path"
import { ActivityLog } from "./activity"
import { cachedFs, DiskCache, defaultCacheDir } from "./cache"
import { Config, loadConfig, saveConfig } from "./config"
import { background, type Fs, ShareFs } from "./fs"
import { LogReader } from "./logs"
import { Run, readName } from "./run"
import { Signal } from "./signal"
import type { Polling, ProjectInfo, ProjectRuns, Projects, RunInfo } from "./types"

const isName = (name: string) => !!name && !name.startsWith(".") && !/[\\/]/.test(name)

type Source = Config["sources"][number]
type Entry = { at: number; value?: unknown; error?: string; loading?: Promise<void> }
type Listing = { runs: { name: string; mtime: number }[]; title?: string }
type Interval = Exclude<keyof Config["polling"], "recentRuns">
export type LogTarget = { test?: string; session?: number }

export class Store {
  static MINUTE = 60_000
  readonly changed = new Signal()
  readonly activity: ActivityLog
  readonly fs: ShareFs
  readonly disk: DiskCache
  readonly logs: LogReader
  private files: Fs
  private runs = new Map<string, Run>()
  private viewers = new Map<string, number>()
  private cache = new Map<string, Entry>()
  private work = new Set<Promise<void>>()
  private kept = new WeakMap<Run, number>()
  private timer?: ReturnType<typeof setTimeout>

  constructor(
    public config: Config,
    private save: (config: Config) => void = () => {},
  ) {
    this.activity = new ActivityLog(config.activity)
    this.fs = new ShareFs({ activity: this.activity })
    this.disk = new DiskCache(config.cache.dir || defaultCacheDir(), config.cache.size * 1024 * 1024)
    this.files = cachedFs(this.fs, this.disk)
    this.logs = new LogReader(this.files)
    void this.disk.loaded.then(() => this.changed.notify())
    this.configure(config)
  }

  get loaded() {
    return this.runs.size
  }

  configure(config: Config) {
    if (JSON.stringify(config.sources) !== JSON.stringify(this.config.sources)) {
      this.runs.clear()
      this.cache.clear()
    }
    this.config = config
    this.fs.concurrency = config.filesystem.concurrency
    this.fs.rate = config.filesystem.rate
    this.fs.timeout = config.filesystem.timeout * 1000
    this.fs.chunk = config.filesystem.chunk * 1024
    this.logs.window = config.logs.window * 1024
    this.activity.capacity = config.activity
    this.disk.limit = config.cache.size * 1024 * 1024
    this.changed.notify()
  }

  update(change: (config: Config) => Config) {
    const config = Config.parse(change(structuredClone(this.config)))
    this.save(config)
    this.configure(config)
  }

  setSynced(project: string, synced: boolean) {
    if (!isName(project)) return
    this.update((config) => {
      const others = config.synced.filter((name) => name !== project)
      return { ...config, synced: synced ? [...others, project] : others }
    })
  }

  view(project: string) {
    this.viewers.set(project, (this.viewers.get(project) ?? 0) + 1)
    return () => this.viewers.set(project, (this.viewers.get(project) ?? 1) - 1)
  }

  projects(): Projects {
    const errors: Projects["errors"] = []
    const names = new Set<string>()
    let loading = false
    for (const source of this.config.sources) {
      const { value, error } = this.sourceProjects(source)
      if (error) errors.push({ source: source.name, error })
      loading ||= value === undefined && !error
      for (const name of value ?? []) names.add(name)
    }
    const shown = Math.max(this.config.polling.recentRuns, 3)
    const projects = [...names].map((name): ProjectInfo => {
      const synced = this.config.synced.includes(name)
      const infos = this.runInfos(name, synced ? this.config.polling.recentRuns : 0, false)
      loading ||= infos.loading
      return { name, title: this.projectTitle(name), synced, runs: infos.runs.slice(0, shown) }
    })
    return { projects, errors, loading }
  }

  project(project: string): ProjectRuns {
    const { runs, loading } = this.runInfos(project, 0, true)
    const synced = this.config.synced.includes(project)
    return { name: project, title: this.projectTitle(project), synced, runs, loading }
  }

  listRuns(project: string) {
    if (!isName(project)) return { runs: [], loading: false }
    const busy = this.viewed(project) || this.viewed("") || this.config.synced.includes(project) || this.active(project)
    let loading = false
    const runs = this.config.sources.flatMap((source) => {
      if (!this.sourceProjects(source).value?.includes(project)) return []
      const { value } = this.peek<Listing>(`runs:${source.name}/${project}`, this.ms(busy ? "list" : "browse"), (old) =>
        this.listSource(source, project, old),
      )
      loading ||= value === undefined
      return (value?.runs ?? []).map((run) => ({ ...run, source: source.name }))
    })
    runs.sort((a, b) => b.mtime - a.mtime || b.name.localeCompare(a.name, undefined, { numeric: true }))
    return { runs, loading }
  }

  runInfos(project: string, count: number, touch: boolean): { runs: RunInfo[]; loading: boolean } {
    const { runs, loading } = this.listRuns(project)
    return {
      loading,
      runs: runs.map((info, index): RunInfo => {
        let run = this.runs.get(`${info.source}/${project}/${info.name}`)
        if (index < count) run = this.run(project, info.source, info.name, touch)
        else if (run && touch) run.lastAccess = Date.now()
        if (run) return { ...info, title: run.title, summary: run.plan && run.summary(), polling: this.polling(run) }
        const dir = this.runDir(info.source, project, info.name)
        const cached = dir === undefined ? undefined : this.disk.summary(dir)
        const polling = cached && (cached.summary.done ? "done" : "stopped")
        return { ...info, title: cached?.title, summary: cached?.summary, polling }
      }),
    }
  }

  run(project: string, source: string, name: string, touch = true) {
    const dir = this.runDir(source, project, name)
    if (!dir) return undefined
    const key = `${source}/${project}/${name}`
    let run = this.runs.get(key)
    if (!run) {
      run = this.load(dir, project, source)
      this.runs.set(key, run)
      this.sync(run, touch)
    }
    if (touch) run.lastAccess = Date.now()
    return run
  }

  check(run: Run) {
    run.lastChange = Date.now()
    this.changed.notify()
    return this.sync(run, true)
  }

  polling(run: Run): Polling {
    const idle = Date.now() - run.active
    if (run.done) return "done"
    if (idle > this.ms("stopAfter")) return "stopped"
    return idle > this.ms("slowAfter") ? "slow" : "live"
  }

  async logFile(run: Run, { test, session }: LogTarget) {
    if (!run.plan) await run.sync()
    if (!run.plan) return undefined
    const file = session !== undefined ? `session.${session}.log.jsonl` : run.plan.tests.find((t) => t.id === test)?.log
    const path = file && resolve(run.dir, file)
    return path?.startsWith(run.dir + sep) ? path : undefined
  }

  async logSize(path: string) {
    const entry = this.cache.get(`size:${path}`)
    if (entry && Date.now() - entry.at < this.ms("run")) return entry.value as number
    const size = (await this.files.stat(path))?.size ?? 0
    this.cache.set(`size:${path}`, { at: Date.now(), value: size })
    return size
  }

  async clearCache() {
    this.runs.clear()
    this.cache.clear()
    this.kept = new WeakMap()
    await this.disk.clear()
    this.activity.add({ kind: "sync", path: this.disk.dir, detail: "cache cleared" })
    this.changed.notify()
  }

  async settled() {
    for (;;) {
      const pending = [...[...this.cache.values()].map((entry) => entry.loading), ...this.work].filter(Boolean)
      if (!pending.length) return
      await Promise.allSettled(pending)
    }
  }

  tick() {
    const now = Date.now()
    for (const [key, entry] of this.cache)
      if (!entry.loading && now - entry.at > 2 * this.ms("browse")) this.cache.delete(key)
    if (this.viewed("")) this.projects()
    const synced = new Set<Run>()
    for (const project of new Set([...this.config.synced, ...this.viewers.keys()])) {
      const isSynced = this.config.synced.includes(project)
      if (!project || !(this.viewed(project) || isSynced)) continue
      const { runs } = this.viewed(project)
        ? this.listRuns(project)
        : background(
            () => this.listRuns(project),
            () => !this.viewed(project),
          )
      if (!isSynced) continue
      for (const { source, name } of runs.slice(0, this.config.polling.recentRuns)) {
        const run = this.run(project, source, name, false)
        if (run) synced.add(run)
      }
    }
    for (const [key, run] of this.runs) {
      if (!(synced.has(run) || run.viewers > 0 || now - run.lastAccess < 2 * Store.MINUTE)) {
        if (now - run.lastAccess > 10 * Store.MINUTE) this.runs.delete(key)
        continue
      }
      const polling = this.polling(run)
      const since = now - run.lastSync
      if (polling === "done" || polling === "stopped") this.track(this.keep(run))
      if (polling === "done" && run.viewers > 0 && since > this.ms("slowRun")) this.replaceIfRerun(key, run)
      const every = this.ms(polling === "slow" ? "slowRun" : run.viewers > 0 ? "run" : "list")
      if ((polling === "live" || polling === "slow") && since >= every) this.sync(run)
    }
  }

  start() {
    const sources = this.config.sources.map((source) => `${source.name} (${source.path})`).join(", ")
    console.log(`GreenDots is serving ${sources || "no sources yet: add some on the settings page"}`)
    const loop = () => {
      try {
        this.tick()
      } catch (error) {
        console.error(error)
      }
      this.timer = setTimeout(loop, this.ms("run"))
    }
    loop()
  }

  async stop() {
    clearTimeout(this.timer)
    await Promise.allSettled(this.work)
    await this.disk.flush()
  }

  private ms(interval: Interval) {
    return this.config.polling[interval] * 1000
  }

  private viewed(project: string) {
    return (this.viewers.get(project) ?? 0) > 0
  }

  private peek<T>(key: string, maxAge: number, load: (old?: T) => Promise<T>): { value?: T; error?: string } {
    const entry = this.cache.get(key) ?? { at: Number.NEGATIVE_INFINITY }
    this.cache.set(key, entry)
    if (Date.now() - entry.at >= maxAge && !entry.loading)
      entry.loading = load(entry.value as T | undefined)
        .then(
          (value) => {
            const changed = entry.error !== undefined || JSON.stringify(value) !== JSON.stringify(entry.value)
            entry.value = value
            entry.error = undefined
            if (changed) this.changed.notify()
          },
          (error) => {
            entry.error = String(error?.message ?? error)
            this.changed.notify()
          },
        )
        .finally(() => {
          entry.at = Date.now()
          entry.loading = undefined
        })
    return { value: entry.value as T | undefined, error: entry.error }
  }

  private sourceProjects(source: Source) {
    const maxAge = this.ms(this.viewed("") ? "list" : "browse")
    return this.peek(`source:${source.name}`, maxAge, () => this.fs.entries(source.path).then(({ dirs }) => dirs))
  }

  private projectTitle(project: string) {
    for (const source of this.config.sources) {
      const title = (this.cache.get(`runs:${source.name}/${project}`)?.value as Listing | undefined)?.title
      if (title) return title
    }
    return undefined
  }

  private async listSource(source: Source, project: string, old?: Listing): Promise<Listing> {
    const dir = join(source.path, project)
    const { dirs, files } = await this.fs.entries(dir)
    await this.disk.loaded
    const runs = await Promise.all(dirs.map(async (name) => ({ name, mtime: await this.runMtime(join(dir, name)) })))
    if (!files.includes("metadata.toml")) return { runs }
    const same = old && JSON.stringify(old.runs.map((run) => run.name)) === JSON.stringify(dirs)
    return { runs, title: same ? old.title : await readName(this.fs, dir) }
  }

  private async runMtime(dir: string) {
    const known = this.disk.mtime(dir)
    if (known !== undefined) return known
    const mtime = (await this.fs.stat(dir))?.mtime
    if (mtime === undefined) return 0
    this.disk.setMtime(dir, mtime)
    return mtime
  }

  private runDir(source: string, project: string, name: string) {
    const path = this.config.sources.find((s) => s.name === source)?.path
    return path && isName(project) && isName(name) ? join(path, project, name) : undefined
  }

  private active(project: string) {
    for (const run of this.runs.values())
      if (run.project === project && ["live", "slow"].includes(this.polling(run))) return true
    return false
  }

  private load(dir: string, project: string, source: string) {
    const run: Run = new Run(this.fs, dir, project, source, async (version) => {
      const snapshot = await this.disk.snapshot(dir, version)
      if (snapshot) this.kept.set(run, 1)
      return snapshot
    })
    run.created = this.disk.mtime(dir) ?? run.created
    return run
  }

  private async keep(run: Run) {
    const final = run.settled(this.ms("slowAfter"))
    if (this.kept.get(run) === run.version || !(final || this.polling(run) === "stopped")) return
    const snapshot = run.snapshot(final)
    if (!snapshot) return
    this.kept.set(run, run.version)
    await this.disk.save(run.dir, snapshot, { version: snapshot.version, summary: run.summary(), title: run.title })
  }

  private sync(run: Run, now = run.viewers > 0) {
    const synced = now
      ? run.sync()
      : background(
          () => run.sync(),
          () => run.viewers === 0,
        )
    return this.track(
      synced.then(
        async (changed) => {
          if (changed) {
            const detail = `version ${run.version}${run.done ? ", done" : ""}`
            this.activity.add({ kind: "sync", path: run.dir, detail })
            this.changed.notify()
          }
          await this.keep(run)
        },
        (error) => this.activity.add({ kind: "sync", path: run.dir, error: String(error?.message ?? error) }),
      ),
    )
  }

  private track(work: Promise<void>) {
    this.work.add(work)
    void work.finally(() => this.work.delete(work))
    return work
  }

  private async replaceIfRerun(key: string, run: Run) {
    run.lastSync = Date.now()
    const mtime = (await this.fs.stat(join(run.dir, "plan.json")))?.mtime
    if (mtime === run.planMtime) return
    this.disk.forget(run.dir)
    const replacement = this.load(run.dir, run.project, run.source)
    replacement.lastAccess = run.lastAccess
    replacement.viewers = run.viewers
    this.runs.set(key, replacement)
    this.sync(replacement)
  }
}

const global = globalThis as { greendots?: Store }

export function store() {
  if (global.greendots) return global.greendots
  const created = new Store(loadConfig(), saveConfig)
  global.greendots = created
  for (const signal of ["SIGTERM", "SIGINT"])
    process.once(signal, () => void created.stop().finally(() => process.exit(0)))
  return created
}
