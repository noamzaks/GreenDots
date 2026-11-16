import type { NextRequest } from "next/server"
import { store } from "./store"

const PING = 25_000

type Send = (json: string) => void

export function api<Context>(handler: (request: NextRequest, context: Context) => Promise<Response>) {
  return async (request: NextRequest, context: Context) => {
    const start = performance.now()
    const response = await handler(request, context).catch((error) =>
      Response.json({ error: String(error?.message ?? error) }, { status: 500 }),
    )
    const path = decodeURIComponent(request.nextUrl.pathname + request.nextUrl.search)
    const detail = `${request.method} ${response.status}`
    store().activity.add({ kind: "api", path, detail, ms: performance.now() - start })
    return response
  }
}

export const notFound = (what: string) => Response.json({ error: `no such ${what}` }, { status: 404 })

export const streaming = (request: NextRequest) => !!request.headers.get("accept")?.includes("text/event-stream")

export const number = (request: NextRequest, key: string) => {
  const value = request.nextUrl.searchParams.get(key)
  return value === null || value === "" ? undefined : Number(value)
}

export function eventStream(request: NextRequest, produce: (send: Send, signal: AbortSignal) => Promise<void>) {
  const { activity } = store()
  const path = decodeURIComponent(request.nextUrl.pathname + request.nextUrl.search)
  const opened = performance.now()
  const encoder = new TextEncoder()
  const body = new ReadableStream({
    async start(controller) {
      const write = (text: string) => {
        if (!request.signal.aborted) controller.enqueue(encoder.encode(text))
      }
      const ping = setInterval(() => write(": ping\n\n"), PING)
      try {
        await produce((json) => write(`data: ${json}\n\n`), request.signal)
      } catch (error) {
        if (!request.signal.aborted)
          write(`data: ${JSON.stringify({ error: String((error as Error)?.message ?? error) })}\n\n`)
      }
      clearInterval(ping)
      activity.add({ kind: "api", path, detail: "stream closed", ms: performance.now() - opened })
      if (!request.signal.aborted) controller.close()
    },
  })
  const headers = {
    "content-type": "text/event-stream",
    "cache-control": "no-cache, no-transform",
    "x-accel-buffering": "no",
  }
  return new Response(body, { headers })
}

export async function watch(request: NextRequest, project: string, compute: () => { loading: boolean }) {
  const unview = store().view(project)
  if (streaming(request))
    return eventStream(request, async (send, signal) => {
      let last = ""
      try {
        while (!signal.aborted) {
          const json = JSON.stringify(compute())
          if (json !== last) send(json)
          last = json
          await store().changed.wait(PING, signal)
        }
      } finally {
        unview()
      }
    })
  try {
    const deadline = Date.now() + store().config.filesystem.timeout * 1000
    let value = compute()
    while (value.loading && Date.now() < deadline) {
      await store().changed.wait(deadline - Date.now())
      value = compute()
    }
    return Response.json(value)
  } finally {
    unview()
  }
}

type RunParams = Promise<{ project: string; source: string; run: string }>

export async function findRun(params: RunParams) {
  const { project, source, run } = await params
  return store().run(project, source, run)
}

export async function findLog(request: NextRequest, params: RunParams) {
  const run = await findRun(params)
  const session = number(request, "session")
  const test = request.nextUrl.searchParams.get("test") ?? ""
  const path = run && (await store().logFile(run, session !== undefined ? { session } : { test }))
  return run && path ? { run, path, state: () => (session === undefined ? run.state(test) : undefined) } : undefined
}
