export type RunRef = { project: string; source: string; run: string }
export type LogTarget = { test: string } | { session: number | string }

const path = (...parts: string[]) => parts.map(encodeURIComponent).join("/")
const target = (log: LogTarget) => ("test" in log ? `test=${encodeURIComponent(log.test)}` : `session=${log.session}`)

export const pages = {
  project: (project: string) => `/project/${path(project)}`,
  run: ({ project, source, run }: RunRef) => `/project/${path(project)}/run/${path(source, run)}`,
  log: (ref: RunRef, log: LogTarget) => `${pages.run(ref)}/log?${target(log)}`,
}

export const apis = {
  projects: "/api/projects",
  project: (project: string) => `/api/projects/${path(project)}`,
  run: ({ project, source, run }: RunRef) => `/api/projects/${path(project)}/runs/${path(source, run)}`,
  log: (ref: RunRef, log: LogTarget) => `${apis.run(ref)}/log?${target(log)}`,
}
