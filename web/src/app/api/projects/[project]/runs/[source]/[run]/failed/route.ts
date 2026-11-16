import { api, findRun, notFound } from "@/lib/api"

export const GET = api(async (_, context: RouteContext<"/api/projects/[project]/runs/[source]/[run]/failed">) => {
  const run = await findRun(context.params)
  if (!run) return notFound("run")
  if (!run.plan) await run.sync()
  const tests = run.plan?.tests ?? []
  return Response.json(tests.filter((test) => run.state(test.id).status === "failed").map((test) => test.id))
})
