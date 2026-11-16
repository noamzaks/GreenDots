import { Signal } from "./signal"

export type ActivityKind = "list" | "stat" | "read" | "sync" | "api"
export type Activity = {
  seq: number
  time: number
  kind: ActivityKind
  path: string
  detail?: string
  bytes?: number
  ms?: number
  error?: string
}

export class ActivityLog {
  readonly changed = new Signal()
  seq = 0
  private entries: Activity[] = []

  constructor(public capacity = 5000) {}

  add(entry: Omit<Activity, "seq" | "time">) {
    this.entries.push({ ...entry, seq: ++this.seq, time: Date.now() })
    if (this.entries.length > this.capacity * 1.1) this.entries = this.entries.slice(-this.capacity)
    this.changed.notify()
  }

  since(seq: number) {
    return this.entries.slice(-this.capacity).filter((entry) => entry.seq > seq)
  }
}
