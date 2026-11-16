export function errorTitle(exception: string) {
  const lines = exception.split("\n").filter((line) => line.trim())
  return (lines.find((line) => line.startsWith("E ")) ?? lines.at(-1) ?? "").replace(/^E\s+/, "").trim()
}

export function failureLocation(exception: string) {
  const match = /^(\S+):(\d+): \w+/.exec(exception.trim().split("\n").at(-1) ?? "")
  return match ? { path: match[1], line: Number(match[2]) } : undefined
}
