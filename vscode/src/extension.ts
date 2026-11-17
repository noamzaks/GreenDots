import * as vscode from "vscode"
import type { ProjectRuns, Projects } from "../../web/src/lib/types"
import { apis, pages, type RunRef } from "../../web/src/lib/urls"
import { openTest } from "./editor"
import { Logs } from "./logs"
import { follow, serverUrl } from "./server"
import { type Node, RunsTree } from "./tree"
import { Watcher } from "./watch"

function watchNewRuns(project: string, watcher: Watcher) {
  let known: Set<string> | undefined
  return follow<ProjectRuns>(
    apis.project(project),
    ({ runs, loading }) => {
      if (loading) return
      const refs = runs.map((info): RunRef => ({ project, source: info.source, run: info.name }))
      for (const ref of refs) if (known && !known.has(apis.run(ref))) watcher.watch(ref)
      known = new Set(refs.map(apis.run))
    },
    (error) => void vscode.window.showWarningMessage(`GreenDots: ${error}`),
  )
}

function page(node: Node) {
  if (node.kind === "project") return pages.project(node.project)
  if (node.kind === "run") return pages.run(node.ref)
  if (node.kind === "test") return pages.log(node.ref, { test: node.id })
  if (node.kind === "session") return pages.log(node.ref, { session: node.worker })
  return "/"
}

export function activate(context: vscode.ExtensionContext) {
  const watcher = new Watcher()
  const logs = new Logs()
  const tree = new RunsTree(watcher)
  const view = vscode.window.createTreeView("greendots.runs", { treeDataProvider: tree, showCollapseAll: true })
  let streams: (() => void)[] = []
  let projects: (() => void) | undefined
  const showProjects = () => {
    if (view.visible) {
      projects ??= follow<Projects>(
        apis.projects,
        (data) => tree.show(data),
        (error) => tree.fail(error),
      )
      return
    }
    projects?.()
    projects = undefined
  }
  const stop = () => {
    for (const stream of [...streams, projects]) stream?.()
    streams = []
    projects = undefined
  }
  const start = () => {
    stop()
    const watched = vscode.workspace.getConfiguration("greendots").get<string[]>("watchProjects", [])
    streams = watched.map((project) => watchNewRuns(project, watcher))
    showProjects()
    tree.reload()
  }
  const register = <T>(name: string, run: (node: T) => unknown) =>
    vscode.commands.registerCommand(`greendots.${name}`, run)
  context.subscriptions.push(
    watcher,
    logs,
    view,
    { dispose: stop },
    view.onDidChangeVisibility(showProjects),
    watcher.changed.event(() => tree.refresh()),
    vscode.workspace.onDidChangeConfiguration((event) => event.affectsConfiguration("greendots") && start()),
    register("refresh", start),
    register("watch", (node: { ref: RunRef }) => watcher.watch(node.ref)),
    register("unwatch", (node: { ref: RunRef }) => watcher.unwatch(node.ref)),
    register("openMatrix", (node: { ref: RunRef }) =>
      vscode.commands.executeCommand("simpleBrowser.show", serverUrl() + pages.run(node.ref)),
    ),
    register("openInBrowser", (node: Node) => vscode.env.openExternal(vscode.Uri.parse(serverUrl() + page(node)))),
    register("openTest", (node: { id: string }) => openTest(node.id)),
    register("openLog", (node: { ref: RunRef; id?: string; worker?: number }) =>
      logs.open(node.ref, node.id !== undefined ? { test: node.id } : { session: node.worker ?? 0 }),
    ),
  )
  start()
}
