---
name: greendots
description: Read pytest runs from a GreenDots server - projects, runs, failures and test logs - through its JSON API. Use when asked about test results, failures or logs that GreenDots shows.
---

# GreenDots

A GreenDots server (e.g. `http://localhost:3000`, or `:7357` for the Fedora package) shows pytest runs. Its API is
plain JSON; `GET /api` (or `/llms.txt`) describes every endpoint. Use `curl -sg` so test ids with `[...]` aren't
treated as globs.

```bash
curl -s $SERVER/api/projects                                           # projects, their latest runs and summaries
curl -s $SERVER/api/projects/<project>                                 # a project's runs, newest first
curl -s $SERVER/api/projects/<project>/runs/<source>/<run>/failed      # ids of the failed tests
curl -s $SERVER/api/projects/<project>/runs/<source>/<run>             # plan, summary and every test's state
curl -sg "$SERVER/api/projects/<project>/runs/<source>/<run>/log?test=<test id>"   # the end of a test's log
```

- A run's state has `summary` (counts by status, `done`) and `tests` (by id: `status`, `exception`, `reason`).
- A log answer has `lines` (`name`, `level`, `time`, `message`) and `start`: pass `&before=<start>` for older lines.
- `?session=<worker>` instead of `?test=` gives output from outside of tests (e.g. import errors).
- To wait for changes, ask for a stream: `curl -sN -H 'Accept: text/event-stream' <url>`.

Pages for a person to open: `$SERVER/project/<project>/run/<source>/<run>` and its `/log?test=<test id>`.
