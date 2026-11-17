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

const failing = (summary: Summary) => summary.failed + summary.collectErrors > 0

export class Watcher implements vscode.Disposable {
  readonly changed = new vscode.EventEmitter<void>()
  private runs = new Map<string, Watched>()
  private latest?: Watched
  private status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left)
  private diagnostics = vscode.languages.createDiagnosticCollection("GreenDots")
  private files = new Map<string, vscode.Uri>()
  private generation = 0

  isWatched(ref: RunRef) {
    return this.runs.has(apis.run(ref))
  }

  watch(ref: RunRef) {
    if (this.isWatched(ref)) return
    for (const other of this.runs.values())
      if (other.ref.project === ref.project && other.summary?.done) this.unwatch(other.ref)
    const watched: Watched = { ref, tests: new Map(), stop: () => {} }
    this.runs.set(apis.run(ref), watched)
    watched.stop = follow<RunUpdate | { waiting: true }>(
      apis.run(ref),
      (update) => this.update(watched, update),
      (error) => void vscode.window.showWarningMessage(`GreenDots: ${error}`),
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

  private notify(watched: Watched, before: Summary, after: Summary) {
    const name = `${watched.title ?? watched.ref.run} (${watched.ref.project})`
    const counts = `${after.passed} passed, ${after.failed} failed, ${after.collectErrors} not collected`
    if (!before.done && after.done)
      void this.show(watched, `${name} ${failing(after) ? "failed" : "passed"}: ${counts}`)
    else if (!failing(before) && failing(after)) void this.show(watched, `${name} is failing: ${counts}`)
  }

  private async show({ ref, summary }: Watched, message: string) {
    const failed = summary && failing(summary)
    const show = failed ? vscode.window.showErrorMessage : vscode.window.showInformationMessage
    const action = await show(`GreenDots: ${message}`, ...(failed ? ["Matrix", "Problems"] : ["Matrix"]))
    if (action === "Matrix") await vscode.commands.executeCommand("greendots.openMatrix", { ref })
    if (action === "Problems") await vscode.commands.executeCommand("workbench.actions.view.problems")
  }

  private showStatus() {
    const summary = this.latest?.summary
    if (!this.latest || !summary) return this.status.hide()
    const { ref, title } = this.latest
    const icon = !summary.done ? "$(sync~spin)" : failing(summary) ? "$(error)" : "$(pass)"
    this.status.text = `${icon} ${title ?? ref.run} $(check) ${summary.passed} $(x) ${summary.failed + summary.collectErrors}`
    this.status.tooltip = `GreenDots: ${ref.project}/${ref.run} (${ref.source})`
    this.status.command = { command: "greendots.openMatrix", title: "Matrix", arguments: [{ ref }] }
    this.status.show()
  }

  private async showFailures() {
    const generation = ++this.generation
    const files = new Map<string, [vscode.Uri, vscode.Diagnostic[]]>()
    for (const { tests, plan } of this.runs.values()) {
      const failed = [...tests].filter(([, test]) => test.status === "failed")
      const failures = [
        ...failed.map(([id, test]) => ({ id, exception: test.exception ?? "" })),
        ...(plan?.errors ?? []),
      ]
      for (const { id, exception } of failures) {
        const location = failureLocation(exception)
        const uri = location && (await this.findFile(location.path))
        if (!location || !uri) continue
        const range = new vscode.Range(location.line - 1, 0, location.line - 1, Number.MAX_SAFE_INTEGER)
        const diagnostic = new vscode.Diagnostic(range, errorTitle(exception), vscode.DiagnosticSeverity.Error)
        diagnostic.source = "GreenDots"
        diagnostic.code = id
        const file = files.get(uri.toString()) ?? [uri, []]
        file[1].push(diagnostic)
        files.set(uri.toString(), file)
      }
    }
    if (generation !== this.generation) return
    this.diagnostics.clear()
    this.diagnostics.set([...files.values()])
  }

  private async findFile(path: string) {
    const uri = this.files.get(path) ?? (await findFile(path))
    if (uri) this.files.set(path, uri)
    return uri
  }
}
