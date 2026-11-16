import { api, watch } from "@/lib/api"
import { store } from "@/lib/store"

type Context = RouteContext<"/api/projects/[project]">

export const GET = api(async (request, context: Context) => {
  const { project } = await context.params
  return watch(request, project, () => store().project(project))
})

export const PUT = api(async (request, context: Context) => {
  const { project } = await context.params
  store().setSynced(project, (await request.json()).synced)
  return new Response(null, { status: 204 })
})
