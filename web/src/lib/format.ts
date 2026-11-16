import dayjs from "dayjs"
import duration from "dayjs/plugin/duration"
import relativeTime from "dayjs/plugin/relativeTime"
import { useEffect, useState } from "react"

dayjs.extend(relativeTime)
dayjs.extend(duration)

export const plural = (count: number, word: string) => `${count.toLocaleString()} ${word}${count === 1 ? "" : "s"}`

export function bytes(count?: number) {
  if (count === undefined) return ""
  if (count < 1024) return `${count} B`
  if (count < 1024 ** 2) return `${(count / 1024).toFixed(1)} KB`
  return `${(count / 1024 ** 2).toFixed(1)} MB`
}

export const ago = (seconds?: number) => (seconds ? dayjs.unix(seconds).fromNow() : "")

export const clock = (seconds: number) => dayjs.unix(seconds).format("HH:mm:ss.SSS")

export function took(from?: number, to?: number) {
  if (!from || !to) return ""
  const seconds = to - from
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`
  return dayjs.duration(seconds, "seconds").format(seconds >= 3600 ? "H[h] m[m]" : "m[m] s[s]")
}

export function useNow(ms = 30_000) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(timer)
  }, [ms])
  return now
}
