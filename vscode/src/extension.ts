import * as vscode from "vscode"
import type { ProjectRuns, Projects } from "../../web/src/lib/types"
import { apis, pages, type RunRef } from "../../web/src/lib/urls"
import { openTest } from "./editor"
import { Logs } from "./logs"
import { fetchJson, follow, serverUrl } from "./server"
import { type Node, RunsTree } from "./tree"
import { Watcher } from "./watch"

const settings = () => vscode.workspace.getConfiguration("greendots")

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

async function selectProject(project?: string | Node) {
  const all = "All projects"
  let picked = typeof project === "string" ? project : project?.kind === "project" ? project.project : undefined
  if (picked === undefined) {
    const names = (await fetchJson<Projects>(apis.projects)).projects.map(({ name }) => name).sort()
    picked = await vscode.window.showQuickPick([all, ...names], { title: "GreenDots project" })
  }
  if (picked === undefined) return
  const target = vscode.workspace.workspaceFolders
    ? vscode.ConfigurationTarget.Workspace
    : vscode.ConfigurationTarget.Global
  await settings().update("project", picked === all || !picked ? undefined : picked, target)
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
  let shown: (() => void) | undefined
  const show = () => {
    if (!view.visible) {
      shown?.()
      shown = undefined
      return
    }
    const project = settings().get<string>("project", "")
    shown ??= follow<Projects | ProjectRuns>(
      project ? apis.project(project) : apis.projects,
      (data) => tree.show(data),
      (error) => tree.fail(error),
    )
  }
  const stop = () => {
    for (const stream of [...streams, shown]) stream?.()
    streams = []
    shown = undefined
  }
  const start = () => {
    stop()
    tree.reload()
    const project = settings().get<string>("project", "")
    view.description = project || undefined
    const watched = new Set(settings().get<string[]>("watchProjects", []))
    if (project) watched.add(project)
    streams = [...watched].map((name) => watchNewRuns(name, watcher))
    show()
  }
  const register = <T>(name: string, run: (node: T) => unknown) =>
    vscode.commands.registerCommand(`greendots.${name}`, run)
  context.subscriptions.push(
    watcher,
    logs,
    view,
    { dispose: stop },
    view.onDidChangeVisibility(show),
    watcher.changed.event(() => tree.refresh()),
    vscode.workspace.onDidChangeConfiguration((event) => event.affectsConfiguration("greendots") && start()),
    register("refresh", start),
    register("selectProject", selectProject),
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
