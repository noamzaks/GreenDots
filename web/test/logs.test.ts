import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { beforeEach, expect, test } from "vitest"
import { ShareFs } from "../src/lib/fs"
import { LogReader } from "../src/lib/logs"

const WINDOW = 256 * 1024

let path: string
beforeEach(() => {
  path = join(mkdtempSync(join(tmpdir(), "greendots-")), "t.log.jsonl")
})

const entry = (message: string, name = "app") =>
  `${JSON.stringify({ name, level: "INFO", time: 1.5, message })
    .replace(/","/g, '", "')
    .replace(/":/g, '": ')
    .replace(/,"time/, ', "time')
    .replace(/5,"message/, '5, "message')}\n`

function write(...lines: string[]) {
  const text = lines.join("")
  writeFileSync(path, text)
  return Buffer.byteLength(text)
}

async function readAll(reader: LogReader, size: number) {
  const messages: string[] = []
  for (let at = 0; at < size; ) {
    const next = await reader.forward(path, at, size)
    messages.push(...next.lines.map((line) => line.message))
    at = next.end
  }
  return messages
}

test("entries are formatted like Python's", () => {
  expect(entry("hi")).toBe('{"name": "app", "level": "INFO", "time": 1.5, "message": "hi"}\n')
})

test("reads the tail, then older and newer lines, without losing or repeating any", async () => {
  const messages = Array.from({ length: 20_000 }, (_, i) => `line ${i}`)
  const size = write(...messages.map((message) => entry(message)))
  const reader = new LogReader(new ShareFs())
  const tail = await reader.before(path, size)
  expect(tail.end).toBe(size)
  const seen = tail.lines.map((line) => line.message)
  for (let start = tail.start; start > 0; ) {
    const older = await reader.before(path, start)
    seen.unshift(...older.lines.map((line) => line.message))
    start = older.start
  }
  expect(seen).toEqual(messages)
  const forward = await reader.forward(path, 0, size)
  expect(forward.lines[0]).toEqual({ offset: 0, name: "app", level: "INFO", time: 1.5, message: "line 0" })
  expect(await readAll(reader, size)).toEqual(messages)
})

test("a line still being written is left for later", async () => {
  const size = write(entry("done"), '{"name": "app", "lev')
  const reader = new LogReader(new ShareFs())
  const tail = await reader.before(path, size)
  expect(tail.lines.map((line) => line.message)).toEqual(["done"])
  expect((await reader.forward(path, tail.end, size)).lines).toEqual([])
})

test("once nothing more will be written, a last line without a newline is shown, however long", async () => {
  const reader = new LogReader(new ShareFs())
  let size = write(entry("done"), "no newline at the end")
  const tail = await reader.before(path, size)
  expect(await reader.forward(path, tail.end, size, true)).toMatchObject({
    end: size,
    lines: [{ message: "no newline at the end" }],
  })
  const long = "x".repeat(WINDOW * 2)
  size = write(entry("done"), long)
  const last = await reader.forward(path, (await reader.before(path, size)).end, size, true)
  expect(last).toMatchObject({ end: size, lines: [{ message: long }] })
})

test("huge lines are read whole, forward and backward", async () => {
  const huge = `${"é".repeat(1_500_000)}"\\ end`
  const size = write(entry("before"), entry(huge), entry("after"))
  const reader = new LogReader(new ShareFs())
  expect(await readAll(reader, size)).toEqual(["before", huge, "after"])
  const tail = await reader.before(path, size)
  expect(tail.lines.at(-1)?.message).toBe("after")
  const older: string[] = []
  for (let start = tail.start; start > 0; ) {
    const chunk = await reader.before(path, start)
    older.unshift(...chunk.lines.map((line) => line.message))
    start = chunk.start
  }
  expect(older).toEqual(["before", huge])
})

test("lines that aren't JSON are shown as they are", async () => {
  const long = "x".repeat(WINDOW * 2)
  const size = write("plain text\n", `${long}\n`)
  const lines = (await readAll(new LogReader(new ShareFs()), size)).map((message) => message.length)
  expect(lines).toEqual(["plain text".length, long.length])
})
