import { join } from "node:path"
import { parse as parseToml } from "smol-toml"
import { type Fs, readText } from "./fs"
import {
  normalizePlan,
  type Plan,
  type PlanTest,
  STATUSES,
  type Status,
  type StatusEvent,
  type Summary,
  type TestState,
} from "./types"

const outcome = (event: StatusEvent) => (event.outcome === "error" ? "failed" : (event.outcome ?? "passed"))

export function applyEvent(test: TestState, event: StatusEvent): TestState {
  switch (event.type) {
    case "start":
      return { status: "running", progress: 0, start: event.time }
    case "progress":
      return { ...test, progress: event.percentage }
    case "finish":
      return { ...test, status: outcome(event), progress: undefined, end: event.time }
    default:
      if (outcome(event) === "failed") {
        const exception = [test.exception, event.exception].filter(Boolean).join("\n\n")
        return { ...test, status: "failed", exception }
      }
      return event.outcome === "skipped" ? { ...test, status: "skipped", reason: event.reason } : test
  }
}

export async function readName(fs: Fs, dir: string) {
  try {
    const { name } = parseToml(await readText(fs, join(dir, "metadata.toml")))
    return typeof name === "string" ? name : undefined
  } catch {
    return undefined
  }
}

const isDone = (test: TestState) => test.status !== "pending" && test.status !== "running"

type Worker = { offset: number; rest: Buffer; finished: boolean }

export type Snapshot = {
  version: number
  final: boolean
  plan: Plan
  tests: Record<string, TestState>
  title?: string
  modified: number
  workers: { offset: number; rest: string; finished: boolean }[]
}

export class Run {
  plan?: Plan
  title?: string
  version = 0
  planVersion = 0
  created = Date.now()
  lastChange = 0
  lastSync = 0
  lastAccess = Date.now()
  viewers = 0
  planMtime?: number
  modified = 0
  full?: { key: string; json: string }
  private tests = new Map<string, TestState & { version: number }>()
  private index = new Map<string, PlanTest>()
  syncing?: Promise<boolean>
  private workers: Worker[] = []

  constructor(
    private fs: Fs,
    readonly dir: string,
    readonly project = "",
    readonly source = "",
    private cached?: (version: number) => Promise<Snapshot | undefined>,
  ) {}

  get active() {
    return Math.max(this.lastChange, this.modified, this.planMtime ?? this.created)
  }

  get done() {
    return !!this.plan && (this.workers.every((worker) => worker.finished) || this.tests.values().every(isDone))
  }

  settled(quiet: number) {
    return this.done && (this.workers.every((worker) => worker.finished) || Date.now() - this.active > quiet)
  }

  sync() {
    this.syncing ??= this.read().finally(() => {
      this.syncing = undefined
      this.lastSync = Date.now()
    })
    return this.syncing
  }

  private async read() {
    const before = [this.version, this.planVersion, this.done]
    if (!this.plan) {
      this.planMtime = (await this.fs.stat(join(this.dir, "plan.json")))?.mtime
      if (this.planMtime === undefined) return false
      const snapshot = await this.cached?.(this.planMtime)
      if (snapshot) this.restore(snapshot)
      else if (!(await this.readPlan())) return false
    }
    await Promise.all(this.workers.map((worker, index) => this.tail(worker, join(this.dir, `status.${index}.jsonl`))))
    return [this.version, this.planVersion, this.done].some((value, index) => value !== before[index])
  }

  private async readPlan() {
    try {
      this.plan = normalizePlan(JSON.parse(await readText(this.fs, join(this.dir, "plan.json"))))
    } catch {
      return false
    }
    for (const test of this.plan.tests) {
      this.tests.set(test.id, { status: "pending", version: 0 })
      this.index.set(test.id, test)
    }
    this.planVersion++
    this.title = await readName(this.fs, this.dir)
    this.workers = Array.from({ length: this.plan.worker_count }, () => ({
      offset: 0,
      rest: Buffer.alloc(0),
      finished: false,
    }))
    return true
  }

  private restore({ plan, tests, title, modified, workers, final }: Snapshot) {
    this.plan = plan
    this.title = title
    this.modified = modified
    for (const test of plan.tests) {
      this.tests.set(test.id, { ...(tests[test.id] ?? { status: "pending" }), version: 1 })
      this.index.set(test.id, test)
    }
    this.version = this.planVersion = 1
    this.workers = workers.map(({ offset, rest, finished }) => ({
      offset,
      rest: Buffer.from(rest, "base64"),
      finished: finished || final,
    }))
  }

  snapshot(final: boolean): Snapshot | undefined {
    if (!this.plan || this.planMtime === undefined) return undefined
    return {
      version: this.planMtime,
      final,
      plan: this.plan,
      tests: Object.fromEntries([...this.tests].map(([id, { version: _, ...test }]) => [id, test])),
      title: this.title,
      modified: this.modified,
      workers: this.workers.map((worker) => ({ ...worker, rest: worker.rest.toString("base64") })),
    }
  }

  private async tail(worker: Worker, file: string) {
    if (worker.finished) return
    const stat = await this.fs.stat(file)
    this.modified = Math.max(this.modified, stat?.mtime ?? 0)
    const size = stat?.size ?? 0
    while (worker.offset < size) {
      const bytes = await this.fs.read(file, worker.offset, Math.min(this.fs.chunk, size - worker.offset))
      if (!bytes.length) return
      worker.offset += bytes.length
      this.parse(worker, bytes)
    }
  }

  private parse(worker: Worker, bytes: Buffer) {
    const chunk = Buffer.concat([worker.rest, bytes])
    const end = chunk.lastIndexOf(10) + 1
    worker.rest = chunk.subarray(end)
    for (const line of chunk.subarray(0, end).toString().split("\n")) {
      let event: StatusEvent
      try {
        event = JSON.parse(line)
      } catch {
        continue
      }
      worker.finished = event.type === "session_finish"
      if (event.type === "plan_update") {
        this.updatePlan(event)
        continue
      }
      const test = this.tests.get(event.test)
      if (test) this.tests.set(event.test, { ...applyEvent(test, event), version: ++this.version })
    }
    if (this.lastSync) this.lastChange = Date.now()
  }

  private updatePlan({ row_params, test: id, name, module, params }: StatusEvent) {
    if (!this.plan) return
    if (row_params) this.plan.row_params = row_params
    const test = id === undefined ? undefined : this.index.get(id)
    if (test)
      Object.assign(test, {
        name: name ?? test.name,
        module: module ?? test.module,
        params: { ...test.params, ...params },
      })
    this.planVersion++
  }

  summary(): Summary {
    const counts = Object.fromEntries(STATUSES.map((status) => [status, 0])) as Record<Status, number>
    const summary: Summary = {
      ...counts,
      total: this.tests.size,
      done: this.done,
      started: this.plan?.started_at,
      updated: this.modified || undefined,
      collectErrors: this.plan?.errors.length ?? 0,
    }
    for (const test of this.tests.values()) {
      summary[test.status]++
      if (summary.done && test.end) summary.ended = Math.max(summary.ended ?? 0, test.end)
    }
    return summary
  }

  state(id: string): TestState {
    const { version: _, ...test } = this.tests.get(id) ?? { status: "pending" }
    return test
  }

  changes(since: number) {
    const changes: Record<string, TestState> = {}
    for (const [id, { version, ...test }] of this.tests) if (version > since) changes[id] = test
    return changes
  }
}
