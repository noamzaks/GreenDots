"use client"

import { useParams as useRouteParams, useSearchParams } from "wouter"

export function decode(part = "") {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

export const useParam = (name: string) => decode((useRouteParams() as Record<string, string | undefined>)[name])

export function useQueryParam(name: string): [string | null, (value: string | null) => void] {
  const [params, setParams] = useSearchParams()
  const set = (value: string | null) =>
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous)
        if (value === null || value === "") next.delete(name)
        else next.set(name, value)
        return next
      },
      { replace: true },
    )
  return [params.get(name), set]
}

export function useRunRef() {
  return { project: useParam("project"), source: useParam("source"), run: useParam("run") }
}
