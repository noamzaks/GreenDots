export const STATUSES = ["passed", "failed", "skipped", "running", "pending"] as const
export type Status = (typeof STATUSES)[number]

export type Param = string | number | boolean
export type PlanTest = {
  id: string
  name: string
  module: string
  params: Record<string, Param>
  log?: string
  keywords?: string[]
}
export type Plan = {
  started_at?: number
  worker_count: number
  row_params: string[]
  tests: PlanTest[]
  errors: { id: string; exception: string }[]
}

export type TestState = {
  status: Status
  progress?: number
  exception?: string
  reason?: string
  start?: number
  end?: number
}

export type StatusEvent = {
  type: "start" | "setup" | "call" | "teardown" | "finish" | "progress" | "session_finish" | "plan_update"
  test: string
  time: number
  outcome?: "passed" | "failed" | "skipped" | "error"
  exception?: string
  reason?: string
  percentage?: number
  row_params?: string[]
  name?: string
  module?: string
  params?: Record<string, Param>
}

export type Summary = Record<Status, number> & {
  total: number
  done: boolean
  started?: number
  ended?: number
  updated?: number
  collectErrors: number
}
export type Polling = "live" | "slow" | "stopped" | "done"
export type RunInfo = {
  source: string
  name: string
  title?: string
  mtime: number
  summary?: Summary
  polling?: Polling
}
export type ProjectInfo = { name: string; title?: string; synced: boolean; runs: RunInfo[] }
export type Projects = { projects: ProjectInfo[]; errors: { source: string; error: string }[]; loading: boolean }
export type ProjectRuns = ProjectInfo & { loading: boolean }
export type RunUpdate = {
  version: number
  planVersion: number
  title?: string
  plan?: Plan
  summary: Summary
  polling: Polling
  tests: Record<string, TestState>
  full: boolean
}

export type LogLine = { offset: number; name: string; level: string; time: number; message: string }
export type LogChunk = { lines: LogLine[]; start: number; end: number; size: number; test?: TestState }
export type LogUpdate = LogChunk & { full: boolean }

type RawTest = Omit<PlanTest, "module" | "log"> & { log?: string; log_file?: string; module?: string }

export function normalizePlan(raw: {
  tests?: RawTest[]
  groups?: Record<string, RawTest[]>
  worker_count?: number
  row_params?: string[]
  started_at?: number
  errors?: Plan["errors"]
}): Plan {
  const grouped = Object.entries(raw.groups ?? {}).flatMap(([module, tests]) =>
    tests.map((test) => ({ ...test, module })),
  )
  const tests = [...(raw.tests ?? []), ...grouped].map(({ log_file, log, module, ...test }) => ({
    ...test,
    params: test.params ?? {},
    module: module ?? test.id.split("::")[0],
    log: log ?? log_file ?? "",
  }))
  return {
    started_at: raw.started_at,
    worker_count: raw.worker_count ?? 1,
    row_params: raw.row_params ?? [],
    tests,
    errors: raw.errors ?? [],
  }
}
