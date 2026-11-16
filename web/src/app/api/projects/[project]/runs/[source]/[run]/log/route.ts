import { api, eventStream, findLog, notFound, number, streaming } from "@/lib/api"
import { store } from "@/lib/store"
import type { LogChunk, LogUpdate } from "@/lib/types"

const isOver = (status?: string) => status !== undefined && status !== "running" && status !== "pending"

export const GET = api(async (request, context: RouteContext<"/api/projects/[project]/runs/[source]/[run]/log">) => {
  const log = await findLog(request, context.params)
  if (!log) return notFound("log")
  const { run, path, state } = log
  const s = store()
  if (!streaming(request)) {
    const size = await s.logSize(path)
    const chunk = await s.logs.before(path, number(request, "before") ?? size, number(request, "bytes"))
    return Response.json({ ...chunk, size, test: state() } satisfies LogChunk)
  }
  return eventStream(request, async (send, signal) => {
    run.viewers++
    try {
      const final = () => (state() ? isOver(state()?.status) : run.done)
      let size = await s.logSize(path)
      const tail = await s.logs.before(path, size)
      const last = final() && tail.end < size ? await s.logs.forward(path, tail.end, size, true) : undefined
      let end = last?.end ?? tail.end
      const lines = [...tail.lines, ...(last?.lines ?? [])]
      send(JSON.stringify({ ...tail, lines, end, size, test: state(), full: true } satisfies LogUpdate))
      let quiet = 0
      let sent = JSON.stringify(state())
      while (!signal.aborted) {
        const over = final()
        const following = quiet < 3 && s.polling(run) !== "stopped"
        await s.changed.wait(following ? s.config.polling.run * 1000 : 25_000, signal)
        if (signal.aborted) break
        run.lastAccess = Date.now()
        if (following) {
          size = await s.logSize(path)
          quiet = size > end || !over ? 0 : quiet + 1
        }
        const test = JSON.stringify(state())
        if (size <= end && test === sent) continue
        const chunk = size > end ? await s.logs.forward(path, end, size, over) : { lines: [], end }
        send(JSON.stringify({ ...chunk, start: end, size, test: state(), full: false } satisfies LogUpdate))
        end = chunk.end
        sent = test
      }
    } finally {
      run.viewers--
    }
  })
})
