import * as assert from "node:assert"
import { type ChildProcess, spawn, spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as vscode from "vscode"
import type { ProjectRuns, Projects } from "../../web/src/lib/types"
import { apis, type RunRef } from "../../web/src/lib/urls"
import { fetchJson } from "../src/server"
import { RunsTree } from "../src/tree"
import { Watcher } from "../src/watch"

const PORT = 3418
const BOOT = "example/test_boards.py::test_boot[jetson-desktop]"

const root = () => vscode.workspace.workspaceFolders?.[0].uri.fsPath ?? ""
const finished: RunRef = { project: "demo", source: "local", run: "finished" }
let source = ""
let server: ChildProcess
let hadSettings = true

function writeRun(run: string, { speed = "0", only = "" } = {}) {
  const pytest = ["run", "--project", "pytest-greendots", "pytest", "example", "-q", "-p", "no:cacheprovider"]
  const filter = only ? ["-k", only] : []
  const child = spawn("uv", [...pytest, ...filter, `--greendots=${join(source, "demo", run)}`], {
    cwd: root(),
    env: { ...process.env, DEMO_SPEED: speed },
    stdio: "ignore",
  })
  return new Promise((resolve) => child.on("exit", resolve))
}

async function waitFor<T>(what: string, check: () => T | Promise<T>, timeout = 60_000): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeout
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
}

const allDiagnostics = () =>
  vscode.languages.getDiagnostics().flatMap(([, diagnostics]) => diagnostics.filter((d) => d.source === "GreenDots"))

const bootDiagnostics = () =>
  vscode.languages
    .getDiagnostics(vscode.Uri.file(join(root(), "example/test_boards.py")))
    .filter((diagnostic) => diagnostic.source === "GreenDots")

suite("GreenDots", () => {
  suiteSetup(async () => {
    source = mkdtempSync(join(tmpdir(), "greendots-vscode-"))
    hadSettings = existsSync(join(root(), ".vscode"))
    await writeRun("finished")
    const config = join(source, "config.json")
    const settings = {
      sources: [{ name: "local", path: source }],
      server: { port: PORT },
      polling: { list: 1 },
      cache: { dir: join(source, ".cache") },
    }
    writeFileSync(config, JSON.stringify(settings))
    server = spawn("node", [join(root(), "web", "bin", "greendots.mjs")], {
      env: { ...process.env, GREENDOTS_CONFIG: config },
      stdio: "inherit",
    })
    await vscode.workspace
      .getConfiguration("greendots")
      .update("server", `http://localhost:${PORT}`, vscode.ConfigurationTarget.Global)
    const ready = async () =>
      fetch(`http://localhost:${PORT}/api`).then(
        (response) => response.ok,
        () => false,
      )
    const deadline = Date.now() + 30_000
    while (!(await ready())) {
      if (Date.now() > deadline) throw new Error("the GreenDots server didn't start: run `bun run build` in web/")
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  })

  suiteTeardown(async () => {
    await vscode.workspace
      .getConfiguration("greendots")
      .update("watchProjects", undefined, vscode.ConfigurationTarget.Global)
    server.kill()
    await new Promise((resolve) => server.on("exit", resolve))
    assert.strictEqual(spawnSync("pgrep", ["-f", source]).status, 1, "a process of the test is still running")
    rmSync(source, { recursive: true, force: true })
    if (!hadSettings) rmSync(join(root(), ".vscode"), { recursive: true, force: true })
  })

  test("lists projects, their runs, and a run's tests by status and session logs", async () => {
    const watcher = new Watcher()
    const tree = new RunsTree(watcher)
    tree.show(await fetchJson<Projects>(apis.projects))
    const projects = await tree.getChildren()
    assert.deepStrictEqual(projects, [{ kind: "project", project: "demo", title: undefined }])
    const runs = await tree.getChildren(projects[0])
    const run = runs.find((node) => node.kind === "run" && node.ref.run === "finished")
    assert.ok(run, `no "finished" run in ${JSON.stringify(runs)}`)
    const children = await tree.getChildren(run)
    const groups = children.flatMap((node) => (node.kind === "status" ? [node] : []))
    assert.deepStrictEqual(
      groups.map((group) => [group.status, group.tests.length]),
      [
        ["failed", 4],
        ["passed", 46],
        ["skipped", 5],
      ],
    )
    const ids = async (status: string) =>
      (await tree.getChildren(groups.find((group) => group.status === status))).map(
        (node) => node.kind === "test" && node.id,
      )
    assert.ok((await ids("failed")).includes(BOOT))
    assert.ok((await ids("passed")).includes("example/test_boards.py::test_flash[rpi4]"))
    assert.deepStrictEqual(children.at(-1), { kind: "session", ref: finished, worker: 0 })
    watcher.dispose()
  })

  test("selects one project, whose runs are then the top level", async () => {
    await vscode.commands.executeCommand("greendots.selectProject", "demo")
    assert.strictEqual(vscode.workspace.getConfiguration("greendots").get("project"), "demo")
    const watcher = new Watcher()
    const tree = new RunsTree(watcher)
    tree.show(await fetchJson<ProjectRuns>(apis.project("demo")))
    const roots = await tree.getChildren()
    assert.ok(roots.every((node) => node.kind === "run" && node.ref.project === "demo"))
    assert.ok(roots.some((node) => node.kind === "run" && node.ref.run === "finished"))
    await vscode.commands.executeCommand("greendots.selectProject", "All projects")
    assert.strictEqual(vscode.workspace.getConfiguration("greendots").get("project"), "")
    watcher.dispose()
  })

  test("opens a test at its definition", async () => {
    const editor = await vscode.commands.executeCommand<vscode.TextEditor>("greendots.openTest", { id: BOOT })
    const lines = readFileSync(join(root(), "example/test_boards.py"), "utf8").split("\n")
    assert.strictEqual(editor.document.uri.fsPath, join(root(), "example/test_boards.py"))
    assert.strictEqual(
      editor.selection.active.line,
      lines.findIndex((line) => line.startsWith("def test_boot")),
    )
  })

  test("shows a watched run's failures in Problems", async () => {
    await vscode.commands.executeCommand("greendots.watch", { ref: finished })
    const [diagnostic] = await waitFor("the failure's diagnostic", () => bootDiagnostics().at(0) && bootDiagnostics())
    assert.strictEqual(diagnostic.message, "AssertionError: kernel panic: no display found")
    assert.strictEqual(diagnostic.range.start.line, 13)
    assert.strictEqual(diagnostic.code, BOOT)
  })

  test("opens a whole log, and a huge line whole", async () => {
    const many = await vscode.commands.executeCommand<vscode.TextEditor>("greendots.openLog", {
      ref: finished,
      id: "example/test_logs.py::test_many_lines",
    })
    await waitFor("all 100,000 lines", () => many.document.lineCount >= 100_000)
    assert.strictEqual(many.document.languageId, "log")
    assert.match(many.document.lineAt(0).text, /DEBUG +chatty: line 0 of a long log$/)
    const huge = await vscode.commands.executeCommand<vscode.TextEditor>("greendots.openLog", {
      ref: finished,
      id: "example/test_logs.py::test_huge_line",
    })
    await waitFor("the huge line", () => huge.document.getText().includes("<- the end"))
    assert.ok(huge.document.getText().includes(`${"x".repeat(5_000_000)} <- the end of a 5 MB line`))
  })

  test("watches new runs of watched projects, and follows their logs live", async () => {
    await vscode.workspace
      .getConfiguration("greendots")
      .update("watchProjects", ["demo"], vscode.ConfigurationTarget.Global)
    await new Promise((resolve) => setTimeout(resolve, 3000))
    const live = writeRun("live", { speed: "0.3", only: "test_boot or test_many_lines" })
    const ref: RunRef = { project: "demo", source: "local", run: "live" }
    await waitFor("the live run's plan", async () => {
      const run = await fetchJson<object>(apis.run(ref)).catch(() => ({}))
      return "plan" in run
    })
    const editor = await vscode.commands.executeCommand<vscode.TextEditor>("greendots.openLog", {
      ref,
      id: "example/test_logs.py::test_many_lines",
    })
    const before = editor.document.lineCount
    await waitFor("only the live run's failure in Problems", () => allDiagnostics().length === 1, 120_000)
    assert.strictEqual(bootDiagnostics().length, 1)
    await waitFor("the live log's lines", () => editor.document.lineCount >= 100_000, 120_000)
    assert.ok(before < 100_000, "the log was already complete when it was opened")
    await live
  })
})
