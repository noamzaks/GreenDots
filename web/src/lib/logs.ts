import type { Fs } from "./fs"
import type { LogLine } from "./types"

const NEWLINE = 10

function parseLine(text: string, offset: number): LogLine {
  try {
    const entry = JSON.parse(text)
    if (entry && typeof entry === "object") {
      const { name = "", level = "INFO", time = 0, message = "" } = entry
      return { offset, name: String(name), level: String(level), time: Number(time), message: String(message) }
    }
  } catch {}
  return { offset, name: "", level: "INFO", time: 0, message: text }
}

function parseLines(bytes: Buffer, offset: number) {
  const lines: LogLine[] = []
  for (let start = 0; start < bytes.length; ) {
    const newline = bytes.indexOf(NEWLINE, start)
    const end = newline < 0 ? bytes.length : newline
    lines.push(parseLine(bytes.toString("utf8", start, end), offset + start))
    start = end + 1
  }
  return lines
}

export class LogReader {
  constructor(
    private fs: Fs,
    public window = 256 * 1024,
  ) {}

  async forward(path: string, from: number, until: number, final = false) {
    const parts: Buffer[] = []
    let end = from
    let complete = false
    while (end < until && !complete) {
      const bytes = await this.fs.read(path, end, Math.min(this.window, until - end))
      if (!bytes.length) break
      parts.push(bytes)
      end += bytes.length
      complete = bytes.includes(NEWLINE)
    }
    const bytes = Buffer.concat(parts)
    const length = final && end >= until ? bytes.length : bytes.lastIndexOf(NEWLINE) + 1
    return { lines: parseLines(bytes.subarray(0, length), from), end: from + length }
  }

  async before(path: string, end: number, window = this.window) {
    const parts: Buffer[] = []
    for (let start = end, step = Math.min(window, this.window); ; step = Math.min(2 * step, this.window)) {
      const from = Math.max(0, start - step)
      parts.unshift(await this.fs.read(path, from, start - from))
      start = from
      const bytes = Buffer.concat(parts)
      const last = bytes.lastIndexOf(NEWLINE) + 1
      const first = start === 0 ? 0 : bytes.indexOf(NEWLINE) + 1
      if (start === 0 || (first > 0 && first < last)) {
        const lines = parseLines(bytes.subarray(first, Math.max(first, last)), start + first)
        return { lines, start: start + first, end: start + Math.max(first, last) }
      }
    }
  }
}
