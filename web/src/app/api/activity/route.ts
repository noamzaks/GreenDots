import { api, eventStream, number, streaming } from "@/lib/api"
import { store } from "@/lib/store"

const BATCH = 250

export const GET = api(async (request) => {
  const { activity } = store()
  const since = number(request, "since") ?? 0
  if (!streaming(request)) return Response.json({ capacity: activity.capacity, entries: activity.since(since) })
  return eventStream(request, async (send, signal) => {
    for (let seq = since; !signal.aborted; ) {
      const entries = activity.since(seq)
      if (entries.length) send(JSON.stringify({ capacity: activity.capacity, entries }))
      seq = activity.seq
      await activity.changed.wait(25_000, signal)
      await new Promise((resolve) => setTimeout(resolve, BATCH))
    }
  })
})
