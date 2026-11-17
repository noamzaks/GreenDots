import * as vscode from "vscode"
import { errorTitle } from "../../web/src/lib/failures"
import type { ProjectRuns, Projects, RunInfo, RunUpdate, Status, Summary, TestState } from "../../web/src/lib/types"
import { apis, type RunRef } from "../../web/src/lib/urls"
import { fetchJson } from "./server"
import type { Watcher } from "./watch"

type Test = { id: string; state: TestState }

export type Node =
  | { kind: "project"; project: string; title?: string }
  | { kind: "run"; ref: RunRef; info: RunInfo }
  | { kind: "status"; ref: RunRef; status: Status; tests: Test[] }
  | ({ kind: "test"; ref: RunRef } & Test)
  | { kind: "session"; ref: RunRef; worker: number }
  | { kind: "message"; text: string }

function ago(seconds: number) {
  const units = [
    ["year", 365 * 24 * 3600],
    ["month", 30 * 24 * 3600],
    ["day", 24 * 3600],
    ["hour", 3600],
    ["minute", 60],
  ] as const
  const offset = seconds - Date.now() / 1000
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" })
  for (const [unit, size] of units) if (Math.abs(offset) >= size) return format.format(Math.round(offset / size), unit)
  return "just now"
}

function counts(summary: Summary) {
  const parts = [`${summary.passed} passed`]
  if (summary.failed) parts.push(`${summary.failed} failed`)
  if (summary.collectErrors) parts.push(`${summary.collectErrors} not collected`)
  if (!summary.done) parts.push(`${summary.running + summary.pending} to go`)
  return parts.join(" · ")
}

const runNodes = (project: string, runs: RunInfo[]) =>
  runs.map((info): Node => ({ kind: "run", ref: { project, source: info.source, run: info.name }, info }))

export class RunsTree implements vscode.TreeDataProvider<Node> {
  static ORDER: Status[] = ["failed", "running", "passed", "skipped", "pending"]
  static ICONS: Record<Status, vscode.ThemeIcon> = {
    failed: new vscode.ThemeIcon("error", new vscode.ThemeColor("testing.iconFailed")),
    running: new vscode.ThemeIcon("sync~spin"),
    passed: new vscode.ThemeIcon("pass", new vscode.ThemeColor("testing.iconPassed")),
    skipped: new vscode.ThemeIcon("debug-step-over", new vscode.ThemeColor("testing.iconSkipped")),
    pending: new vscode.ThemeIcon("circle-outline", new vscode.ThemeColor("testing.iconQueued")),
  }
  private changed = new vscode.EventEmitter<void>()
  readonly onDidChangeTreeData = this.changed.event
  private projects?: Projects
  private project?: ProjectRuns
  private error?: string
  private tests = new Map<string, { version: string; nodes: Promise<Node[]> }>()

  constructor(private watcher: Watcher) {}

  show(data: Projects | ProjectRuns) {
    if ("projects" in data) this.projects = data
    else this.project = data
    this.error = undefined
    this.changed.fire()
  }

  fail(error: string) {
    this.error = error
    this.changed.fire()
  }

  refresh() {
    this.changed.fire()
  }

  reload() {
    this.projects = undefined
    this.project = undefined
    this.tests.clear()
    this.changed.fire()
  }

  getChildren(node?: Node): Node[] | Promise<Node[]> {
    if (!node) return this.roots()
    if (node.kind === "project") return this.runs(node.project)
    if (node.kind === "run") return this.runTests(node.ref, node.info.summary)
    if (node.kind === "status") return node.tests.map((test): Node => ({ kind: "test", ref: node.ref, ...test }))
    return []
  }

  getTreeItem(node: Node): vscode.TreeItem {
    const { Collapsed, Expanded, None } = vscode.TreeItemCollapsibleState
    switch (node.kind) {
      case "message":
        return { label: node.text, iconPath: new vscode.ThemeIcon("info") }
      case "project":
        return {
          id: `project:${node.project}`,
          label: node.title ?? node.project,
          collapsibleState: Collapsed,
          contextValue: "project",
          iconPath: new vscode.ThemeIcon("beaker"),
        }
      case "run": {
        const { info, ref } = node
        const watched = this.watcher.isWatched(ref)
        const started = info.summary?.started ?? info.mtime / 1000
        const description = [info.source, info.summary && counts(info.summary), ago(started), watched && "watching"]
        const failing = info.summary && info.summary.failed + info.summary.collectErrors > 0
        const done = info.summary?.done
        return {
          id: `run:${apis.run(ref)}`,
          label: info.title ?? info.name,
          description: description.filter(Boolean).join(" · "),
          collapsibleState: Collapsed,
          contextValue: watched ? "watchedRun" : "run",
          iconPath: RunsTree.ICONS[!info.summary ? "pending" : failing ? "failed" : done ? "passed" : "running"],
        }
      }
      case "status":
        return {
          id: `status:${apis.run(node.ref)}:${node.status}`,
          label: `${node.status[0].toUpperCase()}${node.status.slice(1)}`,
          description: String(node.tests.length),
          collapsibleState: node.status === "failed" ? Expanded : Collapsed,
          iconPath: RunsTree.ICONS[node.status],
        }
      case "test": {
        const [path, ...names] = node.id.split("::")
        const { exception, reason, status } = node.state
        return {
          id: `test:${apis.run(node.ref)}:${node.id}`,
          label: names.join("::"),
          description: path,
          tooltip: (exception && errorTitle(exception)) || reason || status,
          collapsibleState: None,
          contextValue: "test",
          iconPath: RunsTree.ICONS[status],
          command: { command: "greendots.openTest", title: "Open test", arguments: [node] },
        }
      }
      case "session":
        return {
          id: `session:${apis.run(node.ref)}:${node.worker}`,
          label: `Session log ${node.worker}`,
          collapsibleState: None,
          iconPath: new vscode.ThemeIcon("output"),
          command: { command: "greendots.openLog", title: "Log", arguments: [node] },
        }
    }
  }

  private roots(): Node[] {
    if (this.error) return [{ kind: "message", text: this.error }]
    if (this.project) return runNodes(this.project.name, this.project.runs)
    if (!this.projects) return [{ kind: "message", text: "Loading…" }]
    const errors = this.projects.errors.map(
      ({ source, error }): Node => ({ kind: "message", text: `${source}: ${error}` }),
    )
    const projects = [...this.projects.projects]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((project): Node => ({ kind: "project", project: project.name, title: project.title }))
    return [...errors, ...projects]
  }

  private async runs(project: string) {
    return runNodes(project, (await fetchJson<ProjectRuns>(apis.project(project))).runs)
  }

  private runTests(ref: RunRef, summary?: Summary) {
    const version = JSON.stringify(summary)
    const known = this.tests.get(apis.run(ref))
    if (summary && known?.version === version) return known.nodes
    const nodes = this.fetchTests(ref)
    this.tests.set(apis.run(ref), { version, nodes })
    nodes.catch(() => this.tests.delete(apis.run(ref)))
    return nodes
  }

  private async fetchTests(ref: RunRef): Promise<Node[]> {
    const update = await fetchJson<RunUpdate | { waiting: true }>(apis.run(ref))
    if ("waiting" in update || !update.plan) return [{ kind: "message", text: "Waiting for the run to start" }]
    const byStatus = new Map<Status, Test[]>()
    for (const { id } of update.plan.tests) {
      const state = update.tests[id] ?? { status: "pending" }
      const tests = byStatus.get(state.status) ?? []
      tests.push({ id, state })
      byStatus.set(state.status, tests)
    }
    const groups = RunsTree.ORDER.flatMap((status): Node[] => {
      const tests = byStatus.get(status)
      return tests ? [{ kind: "status", ref, status, tests }] : []
    })
    const workers = Array.from(
      { length: update.plan.worker_count },
      (_, worker): Node => ({ kind: "session", ref, worker }),
    )
    return [...groups, ...workers]
  }
}
