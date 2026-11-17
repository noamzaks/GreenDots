import * as vscode from "vscode"
import { plain } from "../../web/src/lib/escapes"
import type { LogChunk, LogLine, LogUpdate } from "../../web/src/lib/types"
import { apis, type LogTarget, type RunRef } from "../../web/src/lib/urls"
import { fetchJson, follow } from "./server"

type Log = {
  older: string[][]
  lines: string[]
  error?: string
  generation: number
  ready: Promise<void>
  stop: () => void
}

function format(line: LogLine) {
  const date = new Date(line.time * 1000)
  const milliseconds = String(date.getMilliseconds()).padStart(3, "0")
  const time = line.time ? `${date.toTimeString().slice(0, 8)}.${milliseconds}` : " ".repeat(12)
  return `${time} ${line.level.padEnd(8)} ${line.name ? `${line.name}: ` : ""}${plain(line.message)}`
}

export class Logs implements vscode.TextDocumentContentProvider, vscode.Disposable {
  static SCHEME = "greendots-log"
  private changed = new vscode.EventEmitter<vscode.Uri>()
  readonly onDidChange = this.changed.event
  private logs = new Map<string, Log>()
  private pending = new Set<string>()
  private registrations = [
    vscode.workspace.registerTextDocumentContentProvider(Logs.SCHEME, this),
    vscode.workspace.onDidCloseTextDocument((document) => this.close(document.uri)),
  ]

  async open(ref: RunRef, target: LogTarget) {
    const name = "test" in target ? (target.test.split("::").at(-1) ?? target.test) : `session ${target.session}`
    const path = `/${ref.project}/${ref.run}/${name.replaceAll("/", "_")}.log`
    const uri = vscode.Uri.from({ scheme: Logs.SCHEME, path, query: JSON.stringify({ ref, target }) })
    const document = await vscode.workspace.openTextDocument(uri)
    const end = new vscode.Position(document.lineCount, 0)
    return vscode.window.showTextDocument(document, { preview: false, selection: new vscode.Range(end, end) })
  }

  async provideTextDocumentContent(uri: vscode.Uri) {
    const log = this.logs.get(uri.toString()) ?? this.follow(uri)
    await log.ready
    const error = log.error ? [`GreenDots: ${log.error}`] : []
    return [...error, ...log.older.flat(), ...log.lines].join("\n")
  }

  dispose() {
    for (const log of this.logs.values()) log.stop()
    for (const registration of this.registrations) registration.dispose()
    this.changed.dispose()
  }

  private follow(uri: vscode.Uri) {
    const { ref, target }: { ref: RunRef; target: LogTarget } = JSON.parse(uri.query)
    const url = apis.log(ref, target)
    let ready = () => {}
    const log: Log = {
      older: [],
      lines: [],
      generation: 0,
      ready: new Promise((resolve) => (ready = resolve)),
      stop: () => {},
    }
    this.logs.set(uri.toString(), log)
    log.stop = follow<LogUpdate>(
      url,
      (update) => {
        log.error = undefined
        if (update.full) {
          log.lines = update.lines.map(format)
          void this.loadOlder(uri, log, url, update.start)
        } else log.lines.push(...update.lines.map(format))
        ready()
        this.update(uri)
      },
      (error) => {
        log.error = error
        ready()
        this.update(uri)
      },
    )
    return log
  }

  private async loadOlder(uri: vscode.Uri, log: Log, url: string, start: number) {
    const generation = ++log.generation
    log.older = []
    try {
      for (let before = start; before > 0 && generation === log.generation; ) {
        const chunk = await fetchJson<LogChunk>(`${url}&before=${before}`)
        if (generation !== log.generation) return
        log.older.unshift(chunk.lines.map(format))
        before = chunk.start
        this.update(uri)
      }
    } catch (error) {
      log.error = (error as Error).message
      this.update(uri)
    }
  }

  private update(uri: vscode.Uri) {
    const delay = 250
    if (this.pending.has(uri.toString())) return
    this.pending.add(uri.toString())
    setTimeout(() => {
      this.pending.delete(uri.toString())
      this.changed.fire(uri)
    }, delay)
  }

  private close(uri: vscode.Uri) {
    const log = this.logs.get(uri.toString())
    if (!log) return
    log.stop()
    log.generation++
    this.logs.delete(uri.toString())
  }
}
