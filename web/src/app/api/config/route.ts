import { api } from "@/lib/api"
import { Config, configPath, configSchema } from "@/lib/config"
import { store } from "@/lib/store"

const saved = () => Response.json({ config: store().config, path: configPath(), schema: configSchema() })

export const GET = api(async () => saved())

export const PUT = api(async (request) => {
  const parsed = Config.safeParse(await request.json())
  if (!parsed.success) return Response.json({ error: parsed.error.message }, { status: 400 })
  store().update(() => parsed.data)
  return saved()
})
