import { AsyncLocalStorage } from "node:async_hooks"
import { open, readdir, stat } from "node:fs/promises"
import type { ActivityKind, ActivityLog } from "./activity"

export type Stat = { size: number; mtime: number }
export type Fs = {
  chunk: number
  entries(dir: string): Promise<{ dirs: string[]; files: string[] }>
  stat(path: string): Promise<Stat | undefined>
  read(path: string, offset: number, length: number): Promise<Buffer>
}

const lane = new AsyncLocalStorage<() => boolean>()

export const background = <T>(work: () => T, still: () => boolean = () => true) => lane.run(still, work)

export async function readText(fs: Fs, path: string) {
  const parts: Buffer[] = []
  for (let offset = 0; ; ) {
    const part = await fs.read(path, offset, fs.chunk)
    parts.push(part)
    offset += part.length
    if (part.length < fs.chunk) return Buffer.concat(parts).toString("utf8")
  }
}

type Job = { background?: () => boolean; start: () => void; over: boolean }

export class ShareFs implements Fs {
  ops = 0
  concurrency: number
  rate: number
  timeout: number
  chunk: number
  private activity?: ActivityLog
  private waiting: Job[] = []
  private active = 0
  private behind = false
  private next = 0
  private waking = false

  constructor({
    concurrency = 8,
    rate = 0,
    timeout = 30_000,
    chunk = 1 << 20,
    activity,
  }: { concurrency?: number; rate?: number; timeout?: number; chunk?: number; activity?: ActivityLog } = {}) {
    this.concurrency = concurrency
    this.rate = rate
    this.timeout = timeout
    this.chunk = chunk
    this.activity = activity
  }

  entries(dir: string) {
    return this.run("list", dir, async () => {
      const entries = (await readdir(dir, { withFileTypes: true })).filter((entry) => !entry.name.startsWith("."))
      const isDir = (entry: (typeof entries)[number]) => entry.isDirectory() || entry.isSymbolicLink()
      return {
        dirs: entries.filter(isDir).map((entry) => entry.name),
        files: entries.filter((entry) => !isDir(entry)).map((entry) => entry.name),
      }
    })
  }

  stat(path: string) {
    return this.run("stat", path, () => stat(path)).then(
      (result): Stat => ({ size: result.size, mtime: result.mtimeMs }),
      () => undefined,
    )
  }

  read(path: string, offset: number, length: number) {
    return this.run("read", path, async () => {
      const file = await open(path)
      try {
        const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, offset)
        return buffer.subarray(0, bytesRead)
      } finally {
        await file.close()
      }
    })
  }

  private run<T>(kind: ActivityKind, path: string, operation: () => Promise<T>) {
    const background = lane.getStore()
    return new Promise<T>((resolve, reject) => {
      let start = performance.now()
      let timer: ReturnType<typeof setTimeout> | undefined
      const record = (result: { bytes?: number; error?: string }) =>
        this.activity?.add({ kind, path, ms: performance.now() - start, ...result })
      const expire = () => {
        timer = setTimeout(() => {
          job.over = true
          record({ error: "ETIMEDOUT" })
          reject(Object.assign(new Error(`${path}: timed out`), { code: "ETIMEDOUT" }))
        }, this.timeout)
      }
      const job: Job = {
        background,
        over: false,
        start: () => {
          const late = !!background?.()
          if (late) {
            start = performance.now()
            expire()
          }
          this.active++
          this.ops++
          this.behind ||= late
          operation()
            .then(
              (result) => {
                if (job.over) return
                record({ bytes: Buffer.isBuffer(result) ? result.length : undefined })
                resolve(result)
              },
              (error: NodeJS.ErrnoException) => {
                if (job.over) return
                record({ error: error.code ?? String(error) })
                reject(error)
              },
            )
            .finally(() => {
              job.over = true
              clearTimeout(timer)
              this.active--
              if (late) this.behind = false
              this.pump()
            })
        },
      }
      if (!background?.()) expire()
      this.waiting.push(job)
      this.pump()
    })
  }

  private pump() {
    this.waiting = this.waiting.filter((job) => !job.over)
    while (this.active < this.concurrency && this.waiting.length) {
      let index = this.waiting.findIndex((job) => !job.background?.())
      if (index < 0) {
        if (this.behind || this.waking) return
        const wait = this.next - performance.now()
        if (wait > 0) {
          this.waking = true
          setTimeout(() => {
            this.waking = false
            this.pump()
          }, wait)
          return
        }
        this.next = performance.now() + (this.rate ? 1000 / this.rate : 0)
        index = 0
      }
      this.waiting.splice(index, 1)[0].start()
    }
  }
}
