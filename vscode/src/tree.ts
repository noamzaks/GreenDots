import * as vscode from "vscode"
import { errorTitle } from "../../web/src/lib/failures"
import type { ProjectRuns, Projects, RunInfo, RunUpdate, Summary } from "../../web/src/lib/types"
import { apis, type RunRef } from "../../web/src/lib/urls"
import { fetchJson } from "./server"
import type { Watcher } from "./watch"

export type Node =
  | { kind: "project"; project: string; title?: string }
  | { kind: "run"; ref: RunRef; info: RunInfo }
  | { kind: "test"; ref: RunRef; id: string; exception: string }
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

function runIcon(summary?: Summary) {
  if (!summary) return new vscode.ThemeIcon("circle-outline")
  if (summary.failed || summary.collectErrors)
    return new vscode.ThemeIcon("error", new vscode.ThemeColor("testing.iconFailed"))
  if (!summary.done) return new vscode.ThemeIcon("sync~spin")
  return new vscode.ThemeIcon("pass", new vscode.ThemeColor("testing.iconPassed"))
}

export class RunsTree implements vscode.TreeDataProvider<Node> {
  private changed = new vscode.EventEmitter<void>()
  readonly onDidChangeTreeData = this.changed.event
  private projects?: Projects
  private error?: string
  private failed = new Map<string, { version: string; nodes: Promise<Node[]> }>()

  constructor(private watcher: Watcher) {}

  show(projects: Projects) {
    this.projects = projects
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
    this.failed.clear()
    this.changed.fire()
  }

  getChildren(node?: Node): Node[] | Promise<Node[]> {
    if (!node) return this.roots()
    if (node.kind === "project") return this.runs(node.project)
    if (node.kind === "run") return this.failures(node.ref, node.info.summary)
    return []
  }

  getTreeItem(node: Node): vscode.TreeItem {
    const { Collapsed, None } = vscode.TreeItemCollapsibleState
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
        return {
          id: `run:${apis.run(ref)}`,
          label: info.title ?? info.name,
          description: description.filter(Boolean).join(" · "),
          collapsibleState: Collapsed,
          contextValue: watched ? "watchedRun" : "run",
          iconPath: runIcon(info.summary),
        }
      }
      case "test": {
        const [path, ...names] = node.id.split("::")
        return {
          id: `test:${apis.run(node.ref)}:${node.id}`,
          label: names.join("::"),
          description: path,
          tooltip: errorTitle(node.exception) || node.id,
          collapsibleState: None,
          contextValue: "test",
          iconPath: new vscode.ThemeIcon("error", new vscode.ThemeColor("testing.iconFailed")),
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
    if (!this.projects) return [{ kind: "message", text: "Loading…" }]
    const errors = this.projects.errors.map(
      ({ source, error }): Node => ({ kind: "message", text: `${source}: ${error}` }),
    )
    const projects = [...this.projects.projects]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((project): Node => ({ kind: "project", project: project.name, title: project.title }))
    return [...errors, ...projects]
  }

  private async runs(project: string): Promise<Node[]> {
    const { runs } = await fetchJson<ProjectRuns>(apis.project(project))
    return runs.map((info) => ({ kind: "run", ref: { project, source: info.source, run: info.name }, info }))
  }

  private failures(ref: RunRef, summary?: Summary) {
    const version = JSON.stringify([summary?.failed, summary?.collectErrors, summary?.done])
    const known = this.failed.get(apis.run(ref))
    if (summary && known?.version === version) return known.nodes
    const nodes = this.fetchFailures(ref)
    this.failed.set(apis.run(ref), { version, nodes })
    nodes.catch(() => this.failed.delete(apis.run(ref)))
    return nodes
  }

  private async fetchFailures(ref: RunRef): Promise<Node[]> {
    const update = await fetchJson<RunUpdate | { waiting: true }>(apis.run(ref))
    if ("waiting" in update || !update.plan) return [{ kind: "message", text: "Waiting for the run to start" }]
    const failed = update.plan.tests.flatMap((test): Node[] => {
      const state = update.tests[test.id]
      return state?.status === "failed" ? [{ kind: "test", ref, id: test.id, exception: state.exception ?? "" }] : []
    })
    const sessions = Array.from(
      { length: update.plan.worker_count },
      (_, worker): Node => ({ kind: "session", ref, worker }),
    )
    return [...failed, ...sessions]
  }
}
