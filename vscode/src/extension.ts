import * as vscode from "vscode"
import type { Projects } from "../../web/src/lib/types"
import { apis, pages, type RunRef } from "../../web/src/lib/urls"
import { openTest } from "./editor"
import { Logs } from "./logs"
import { follow, serverUrl } from "./server"
import { type Node, RunsTree } from "./tree"
import { Watcher } from "./watch"

const watchedProjects = () => vscode.workspace.getConfiguration("greendots").get<string[]>("watchProjects", [])

function followProjects(tree: RunsTree, watcher: Watcher) {
  const seen = new Set<string>()
  let first = true
  return follow<Projects>(
    apis.projects,
    (projects) => {
      tree.show(projects)
      for (const project of projects.projects) {
        const [latest] = project.runs
        if (!latest || !watchedProjects().includes(project.name)) continue
        const ref = { project: project.name, source: latest.source, run: latest.name }
        if (seen.has(apis.run(ref))) continue
        seen.add(apis.run(ref))
        if (!first || !latest.summary?.done) watcher.watch(ref)
      }
      first = false
    },
    (error) => tree.fail(error),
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
  let stop: (() => void) | undefined
  const sync = () => {
    const wanted = view.visible || watchedProjects().length > 0
    if (wanted && !stop) stop = followProjects(tree, watcher)
    if (!wanted && stop) {
      stop()
      stop = undefined
    }
  }
  const restart = () => {
    stop?.()
    stop = undefined
    sync()
    tree.refresh()
  }
  const register = <T>(name: string, run: (node: T) => unknown) =>
    vscode.commands.registerCommand(`greendots.${name}`, run)
  context.subscriptions.push(
    watcher,
    logs,
    view,
    { dispose: () => stop?.() },
    view.onDidChangeVisibility(sync),
    watcher.changed.event(() => tree.refresh()),
    vscode.workspace.onDidChangeConfiguration((event) => event.affectsConfiguration("greendots") && restart()),
    register("refresh", () => restart()),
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
  sync()
}
