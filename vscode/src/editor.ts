import { isAbsolute } from "node:path"
import * as vscode from "vscode"

const exists = (uri: vscode.Uri) =>
  vscode.workspace.fs.stat(uri).then(
    () => true,
    () => false,
  )

export async function findFile(path: string): Promise<vscode.Uri | undefined> {
  if (isAbsolute(path)) return (await exists(vscode.Uri.file(path))) ? vscode.Uri.file(path) : undefined
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    const uri = vscode.Uri.joinPath(folder.uri, path)
    if (await exists(uri)) return uri
  }
  const [found] = await vscode.workspace.findFiles(`**/${path}`, "**/node_modules/**", 1)
  return found
}

export async function openTest(id: string) {
  const [path, ...names] = id.split("::")
  const uri = await findFile(path)
  if (!uri) {
    void vscode.window.showWarningMessage(`GreenDots: ${path} isn't in this workspace`)
    return undefined
  }
  const document = await vscode.workspace.openTextDocument(uri)
  const name = (names.at(-1) ?? "").replace(/\[.*$/, "")
  const definition = new RegExp(`^\\s*(async\\s+)?def\\s+${name}\\b`)
  const lines = document.getText().split("\n")
  const line = Math.max(
    0,
    lines.findIndex((text) => definition.test(text)),
  )
  const position = new vscode.Position(line, 0)
  return vscode.window.showTextDocument(document, { selection: new vscode.Range(position, position), preview: false })
}
