<img src="dist/icon.png" alt="GreenDots" width="96" align="right">

# GreenDots for VS Code

Live pytest results from [GreenDots](https://github.com/noamzaks/GreenDots), next to your code. See your runs as they
happen, jump from a failure to the line that failed, read logs in the editor, and get notified when a run fails or
finishes.

## Features

- **Runs**: the GreenDots sidebar lists projects, their runs with their results, and each run's tests, grouped by
  status (failed, running, passed, skipped, pending), and session logs.
- **Select project** (the filter button) to see only one project's runs.
- **Tests**: click a test to open it at its definition.
- **Logs**: open a test's log, or a worker's session log, in a tab that follows new lines while the test runs. No line
  is cut, however long.
- **Watch** a run (the eye button) for:
  - a notification when it starts failing and when it finishes,
  - its progress in the status bar,
  - its failures in Problems, at the line that failed.
- **Watched projects**: new runs of the selected project and of the projects in `greendots.watchProjects` are watched
  as soon as they start.
- **Matrix**: open a run's live test matrix inside VS Code, or anything in your browser.

## Requirements

A GreenDots server, such as the `greendots` Fedora package's service. The extension reads everything from its JSON API.

## Settings

| Setting                   | Default                 |                                                   |
| ------------------------- | ----------------------- | ------------------------------------------------- |
| `greendots.server`        | `http://localhost:7357` | The GreenDots server (the Fedora package's port). |
| `greendots.project`       | `""`                    | Show only this project's runs (empty: all).       |
| `greendots.watchProjects` | `[]`                    | More projects whose new runs are watched.         |
