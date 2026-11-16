import * as vscode from "vscode"
import { errorTitle, failureLocation } from "../../web/src/lib/failures"
import type { Plan, RunUpdate, Summary, TestState } from "../../web/src/lib/types"
import { apis, type RunRef } from "../../web/src/lib/urls"
import { findFile } from "./editor"
import { follow } from "./server"

type Watched = {
  ref: RunRef
  title?: string
  plan?: Plan
  summary?: Summary
  tests: Map<string, TestState>
  stop: () => void
}

export class Watcher implements vscode.Disposable {
  readonly changed = new vscode.EventEmitter<void>()
  private runs = new Map<string, Watched>()
  private latest?: Watched
  private status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left)
  private diagnostics = vscode.languages.createDiagnosticCollection("GreenDots")
  private files = new Map<string, Promise<vscode.Uri | undefined>>()
  private generation = 0

  isWatched(ref: RunRef) {
    return this.runs.has(apis.run(ref))
  }

  watch(ref: RunRef) {
    if (this.isWatched(ref)) return
    const watched: Watched = { ref, tests: new Map(), stop: () => {} }
    this.runs.set(apis.run(ref), watched)
    watched.stop = follow<RunUpdate | { waiting: true }>(
      apis.run(ref),
      (update) => this.update(watched, update),
      (error) => this.fail(watched, error),
    )
    this.changed.fire()
  }

  unwatch(ref: RunRef) {
    const watched = this.runs.get(apis.run(ref))
    if (!watched) return
    watched.stop()
    this.runs.delete(apis.run(ref))
    if (this.latest === watched) this.latest = [...this.runs.values()].at(-1)
    this.showStatus()
    void this.showFailures()
    this.changed.fire()
  }

  dispose() {
    for (const watched of this.runs.values()) watched.stop()
    this.status.dispose()
    this.diagnostics.dispose()
    this.changed.dispose()
  }

  private update(watched: Watched, update: RunUpdate | { waiting: true }) {
    if ("waiting" in update) return
    const before = watched.summary
    if (update.full) watched.tests.clear()
    for (const [id, test] of Object.entries(update.tests)) watched.tests.set(id, test)
    watched.plan = update.plan ?? watched.plan
    watched.title = update.title
    watched.summary = update.summary
    this.latest = watched
    if (before) this.notify(watched, before, update.summary)
    if (update.summary.done) watched.stop()
    this.showStatus()
    void this.showFailures()
  }

  private fail(watched: Watched, error: string) {
    if (this.latest !== watched) return
    this.status.text = `$(warning) ${watched.title ?? watched.ref.run}`
    this.status.tooltip = error
    this.status.show()
  }

  private notify(watched: Watched, before: Summary, after: Summary) {
    const name = `${watched.title ?? watched.ref.run} (${watched.ref.project})`
    const counts = `${after.passed} passed, ${after.failed} failed, ${after.skipped} skipped`
    if (!before.done && after.done)
      this.show(watched, `${name} ${after.failed ? "failed" : "passed"}: ${counts}`, after)
    else if (!before.failed && after.failed) this.show(watched, `${name} is failing: ${counts}`, after)
  }

  private async show(watched: Watched, message: string, summary: Summary) {
    const show = summary.failed ? vscode.window.showErrorMessage : vscode.window.showInformationMessage
    const actions = summary.failed ? ["Matrix", "Problems"] : ["Matrix"]
    const action = await show(`GreenDots: ${message}`, ...actions)
    if (action === "Matrix") await vscode.commands.executeCommand("greendots.openMatrix", { ref: watched.ref })
    if (action === "Problems") await vscode.commands.executeCommand("workbench.actions.view.problems")
  }

  private showStatus() {
    const watched = this.latest
    if (!watched?.summary) {
      this.status.hide()
      return
    }
    const { summary, ref } = watched
    const icon = !summary.done ? "$(sync~spin)" : summary.failed ? "$(error)" : "$(pass)"
    this.status.text = `${icon} ${watched.title ?? ref.run} $(check) ${summary.passed} $(x) ${summary.failed}`
    this.status.tooltip = `GreenDots: ${ref.project}/${ref.run} (${ref.source})`
    this.status.command = { command: "greendots.openMatrix", title: "Matrix", arguments: [{ ref }] }
    this.status.show()
  }

  private async showFailures() {
    const generation = ++this.generation
    const files = new Map<string, { uri: vscode.Uri; diagnostics: vscode.Diagnostic[] }>()
    for (const watched of this.runs.values()) {
      const tests = [...watched.tests].map(([id, test]) => ({ id, exception: test.exception ?? "" }))
      for (const { id, exception } of [...tests, ...(watched.plan?.errors ?? [])]) {
        const location = failureLocation(exception)
        if (!location) continue
        const uri = await this.findFile(location.path)
        if (!uri) continue
        const line = location.line - 1
        const range = new vscode.Range(line, 0, line, Number.MAX_SAFE_INTEGER)
        const diagnostic = new vscode.Diagnostic(range, errorTitle(exception), vscode.DiagnosticSeverity.Error)
        diagnostic.source = "GreenDots"
        diagnostic.code = id
        const file = files.get(uri.toString()) ?? { uri, diagnostics: [] }
        file.diagnostics.push(diagnostic)
        files.set(uri.toString(), file)
      }
    }
    if (generation !== this.generation) return
    this.diagnostics.clear()
    this.diagnostics.set([...files.values()].map(({ uri, diagnostics }) => [uri, diagnostics]))
  }

  private findFile(path: string) {
    const known = this.files.get(path) ?? findFile(path)
    this.files.set(path, known)
    return known
  }
}
