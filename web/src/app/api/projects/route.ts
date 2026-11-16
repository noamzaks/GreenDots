import { api, watch } from "@/lib/api"
import { store } from "@/lib/store"

export const GET = api((request) => watch(request, "", () => store().projects()))
