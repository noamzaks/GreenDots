import * as vscode from "vscode"

export const serverUrl = () =>
  vscode.workspace.getConfiguration("greendots").get("server", "http://localhost:3000").replace(/\/+$/, "")

export async function fetchJson<T>(path: string): Promise<T> {
  const response = await fetch(serverUrl() + path)
  const body: unknown = await response.json()
  if (!response.ok) throw new Error(`${path}: ${(body as { error?: string }).error ?? response.statusText}`)
  return body as T
}

async function readEvents(path: string, signal: AbortSignal, onEvent: (data: string) => void) {
  const response = await fetch(serverUrl() + path, { headers: { accept: "text/event-stream" }, signal })
  if (!response.ok || !response.body) throw new Error(`${path}: ${response.status} ${response.statusText}`)
  let buffer = ""
  for await (const text of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += text
    const events = buffer.split("\n\n")
    buffer = events.pop() ?? ""
    for (const event of events) {
      const lines = event.split("\n").filter((line) => line.startsWith("data: "))
      if (lines.length) onEvent(lines.map((line) => line.slice("data: ".length)).join("\n"))
    }
  }
}

export function follow<T>(path: string, onMessage: (data: T) => void, onError: (error: string) => void) {
  const retry = 5000
  const controller = new AbortController()
  let reported: string | undefined
  const report = (error: string) => {
    if (error !== reported) onError(error)
    reported = error
  }
  const loop = async () => {
    while (!controller.signal.aborted) {
      try {
        await readEvents(path, controller.signal, (data) => {
          const message = JSON.parse(data)
          if (message?.error) return report(message.error)
          reported = undefined
          onMessage(message)
        })
      } catch (error) {
        if (controller.signal.aborted) return
        report(`Can't reach ${serverUrl()}: ${(error as Error).message}`)
      }
      await new Promise((resolve) => setTimeout(resolve, retry))
    }
  }
  void loop()
  return () => controller.abort()
}
