"use client"

import type { MantineColor } from "@mantine/core"
import { useEffect, useRef, useState } from "react"
import type { LogChunk, LogLine, LogUpdate, Plan, Polling, RunUpdate, Status, Summary, TestState } from "./types"

export async function fetcher(url: string) {
  const response = await fetch(url)
  const body = await response.json()
  if (!response.ok) throw new Error(body.error ?? response.statusText)
  return body
}

export type RunRef = { project: string; source: string; run: string }
export type LogTarget = { test: string } | { session: number | string }

const path = (...parts: string[]) => parts.map(encodeURIComponent).join("/")
const target = (log: LogTarget) => ("test" in log ? `test=${encodeURIComponent(log.test)}` : `session=${log.session}`)

export const pages = {
  project: (project: string) => `/project/${path(project)}`,
  run: ({ project, source, run }: RunRef) => `/project/${path(project)}/run/${path(source, run)}`,
  log: (ref: RunRef, log: LogTarget) => `${pages.run(ref)}/log?${target(log)}`,
}

export const apis = {
  project: (project: string) => `/api/projects/${path(project)}`,
  run: ({ project, source, run }: RunRef) => `/api/projects/${path(project)}/runs/${path(source, run)}`,
  log: (ref: RunRef, log: LogTarget) => `${apis.run(ref)}/log?${target(log)}`,
}

export const COLORS: Record<Status, MantineColor> = {
  passed: "green",
  failed: "red",
  skipped: "yellow",
  running: "blue",
  pending: "gray",
}

export function errorTitle(exception: string) {
  const lines = exception.split("\n").filter((line) => line.trim())
  return (lines.find((line) => line.startsWith("E ")) ?? lines.at(-1) ?? "").replace(/^E\s+/, "").trim()
}

export function hash(text: string) {
  let value = 0x811c9dc5
  for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 0x01000193)
  return (value >>> 0).toString(36)
}

export function follow(url: string, onMessage: (data: unknown) => void, onError: (error?: string) => void = () => {}) {
  let source: EventSource | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let delay = 1000
  const open = () => {
    source = new EventSource(url)
    source.onmessage = (event) => {
      delay = 1000
      const data = JSON.parse(event.data)
      onError(data?.error)
      if (!data?.error) onMessage(data)
    }
    source.onerror = () => {
      onError("Disconnected, reconnecting…")
      if (source?.readyState !== EventSource.CLOSED) return
      retry = setTimeout(open, delay)
      delay = Math.min(delay * 2, 30_000)
    }
  }
  open()
  return () => {
    clearTimeout(retry)
    source?.close()
  }
}

const remembered = new Map<string, unknown>()

function remember<T>(key: string, value: T) {
  remembered.delete(key)
  remembered.set(key, value)
  for (const old of remembered.keys()) if (remembered.size > 10) remembered.delete(old)
  return value
}

export function useEventStream<T>(url: string | null, onMessage: (data: T) => void, background = false) {
  const handler = useRef(onMessage)
  useEffect(() => {
    handler.current = onMessage
  })
  const [error, setError] = useState<string>()
  const [fresh, setFresh] = useState(false)
  useEffect(() => {
    if (!url) return
    let close: (() => void) | undefined
    const visibility = () => {
      if (document.hidden && !background) {
        close?.()
        close = undefined
        setFresh(false)
        return
      }
      close ??= follow(
        url,
        (data) => {
          setFresh(true)
          handler.current(data as T)
        },
        (error) => {
          setError(error)
          if (error) setFresh(false)
        },
      )
    }
    visibility()
    document.addEventListener("visibilitychange", visibility)
    return () => {
      close?.()
      setFresh(false)
      document.removeEventListener("visibilitychange", visibility)
    }
  }, [url, background])
  return { error, refreshing: !fresh }
}

export function useStream<T>(url: string) {
  const [latest, setLatest] = useState<{ url: string; data: T }>()
  const data = latest?.url === url ? latest.data : (remembered.get(url) as T | undefined)
  const stream = useEventStream<T>(url, (data) => setLatest({ url, data: remember(url, data) }))
  return { data, ...stream }
}

export type RunData = {
  version: number
  title?: string
  plan?: Plan
  summary?: Summary
  polling?: Polling
  tests: Map<string, TestState>
  waiting?: boolean
}

export function useRun(ref: RunRef, background = false) {
  const url = apis.run(ref)
  const [data, setData] = useState(() => (remembered.get(url) as RunData) ?? { version: 0, tests: new Map() })
  const stream = useEventStream<RunUpdate | { waiting: true }>(
    url,
    (update) =>
      setData((data) => {
        if ("waiting" in update) return { ...data, waiting: true }
        const tests = new Map(update.full ? [] : data.tests)
        for (const [id, test] of Object.entries(update.tests)) tests.set(id, test)
        const { title, summary, polling, version } = update
        return remember(url, { version, title, summary, polling, plan: update.plan ?? data.plan, tests })
      }),
    background,
  )
  return { ...data, ...stream }
}

type Log = { lines: LogLine[]; start: number; tailStart: number; size: number; test?: TestState; loaded: boolean }

export function useLog(ref: RunRef, log: LogTarget) {
  const url = apis.log(ref, log)
  const [state, setState] = useState<Log>(
    () => (remembered.get(url) as Log) ?? { lines: [], start: 0, tailStart: 0, size: 0, loaded: false },
  )
  const start = useRef<number | undefined>(state.loaded ? state.start : undefined)
  const loading = useRef(false)
  const stream = useEventStream<LogUpdate>(url, (update) => {
    if (update.full) start.current = update.start
    setState((state) =>
      remember(url, {
        lines: update.full ? update.lines : [...state.lines, ...update.lines],
        start: update.full ? update.start : state.start,
        tailStart: update.full ? update.start : state.tailStart,
        size: update.size,
        test: update.test,
        loaded: true,
      }),
    )
  })
  const loadOlder = async () => {
    if (!start.current || loading.current) return
    loading.current = true
    try {
      const chunk: LogChunk = await fetcher(`${url}&before=${start.current}`)
      start.current = chunk.start
      setState((state) => remember(url, { ...state, lines: [...chunk.lines, ...state.lines], start: chunk.start }))
    } finally {
      loading.current = false
    }
  }
  const loadAll = async () => {
    while (start.current) await loadOlder()
  }
  return { ...state, ...stream, loadOlder, loadAll }
}
