import { version } from "../../../package.json"

const DOCS = `# GreenDots ${version} API

GreenDots shows pytest runs live: a source is a directory of projects, a project a directory of runs.
Everything the UI shows comes from this API. Responses are JSON. GET endpoints marked "stream" send the
same JSON as server-sent events instead when asked to (Accept: text/event-stream): the current state first,
then changes as they happen.

A run is addressed as /api/projects/<project>/runs/<source>/<run>, below <run>.
A log is a test's (?test=<test id>) or, for output outside of tests, a worker's (?session=<worker>).

GET    /api/projects                  stream: every project, with its latest runs and their summaries
GET    /api/projects/<project>        stream: a project's runs, newest first
PUT    /api/projects/<project>        {"synced": true|false}: keep its latest runs up to date in the background
GET    <run>                          stream: the plan (tests with their module, name and params), a summary,
                                      and each test's state (status, exception, reason, start, end);
                                      {"waiting": true} until the run has a plan
GET    <run>/failed                   the ids of the failed tests
POST   <run>/check                    checks a run that stopped changing, and resumes checking it
GET    <run>/log?test=<id>            the last lines of the log: {lines: [{offset, name, level, time, message}],
                                      start, end, size, test}; &before=<offset> for the lines before an offset,
                                      &bytes=<n> for fewer; stream: the end of the log, then new lines
GET    /api/config                    {config, path, schema}: the settings, their file and their JSON schema
PUT    /api/config                    replaces the settings
GET    /api/cache                     where finished runs are cached and how many bytes they take
DELETE /api/cache                     clears the cache
GET    /api/activity?since=<seq>      stream: filesystem operations, syncs and requests

Examples:
  curl -s localhost:3000/api/projects
  curl -s localhost:3000/api/projects/demo/runs/local/run-1/failed
  curl -sg 'localhost:3000/api/projects/demo/runs/local/run-1/log?test=example/test_network.py::test_echo[aarch64-quic]'
  curl -sN -H 'Accept: text/event-stream' localhost:3000/api/projects/demo/runs/local/run-1

Pages: /project/<project>, /project/<project>/run/<source>/<run>, and its /log?test=<id>.
`

export function GET() {
  return new Response(DOCS, { headers: { "content-type": "text/plain; charset=utf-8" } })
}
