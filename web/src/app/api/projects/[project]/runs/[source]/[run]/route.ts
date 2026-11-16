import { api, eventStream, findRun, notFound, streaming } from "@/lib/api"
import type { Run } from "@/lib/run"
import { store } from "@/lib/store"
import type { RunUpdate } from "@/lib/types"

type Sent = { version: number; planVersion: number; rest: string }

function update(run: Run, sent?: Sent): RunUpdate {
  const { plan } = run
  return {
    full: !sent,
    version: run.version,
    planVersion: run.planVersion,
    title: run.title,
    plan:
      plan && run.planVersion !== sent?.planVersion
        ? { ...plan, tests: plan.tests.map(({ log: _, ...test }) => test) }
        : undefined,
    summary: run.summary(),
    polling: store().polling(run),
    tests: run.changes(sent?.version ?? -1),
  }
}

function current(run: Run): Sent {
  const rest = JSON.stringify([run.title, run.summary(), store().polling(run)])
  return { version: run.version, planVersion: run.planVersion, rest }
}

function full(run: Run) {
  const key = JSON.stringify(current(run))
  if (run.full?.key !== key) run.full = { key, json: JSON.stringify(update(run)) }
  return run.full.json
}

export const GET = api(async (request, context: RouteContext<"/api/projects/[project]/runs/[source]/[run]">) => {
  const run = await findRun(context.params)
  if (!run) return notFound("run")
  if (!streaming(request)) {
    if (!run.plan) await run.sync()
    if (!run.plan) return Response.json({ waiting: true })
    return new Response(full(run), { headers: { "content-type": "application/json" } })
  }
  return eventStream(request, async (send, signal) => {
    run.viewers++
    try {
      let sent: Sent | undefined
      while (!signal.aborted) {
        run.lastAccess = Date.now()
        if (!run.plan) await Promise.allSettled([run.syncing])
        if (!run.plan) send(JSON.stringify({ waiting: true }))
        else if (JSON.stringify(current(run)) !== JSON.stringify(sent)) {
          send(sent ? JSON.stringify(update(run, sent)) : full(run))
          sent = current(run)
        }
        await store().changed.wait(25_000, signal)
      }
    } finally {
      run.viewers--
    }
  })
})
