import { api, findRun, notFound } from "@/lib/api"
import { store } from "@/lib/store"

export const POST = api(async (_, context: RouteContext<"/api/projects/[project]/runs/[source]/[run]/check">) => {
  const run = await findRun(context.params)
  if (!run) return notFound("run")
  await store().check(run)
  return new Response(null, { status: 204 })
})
