# GreenDots for VS Code

Your GreenDots runs, next to your code. It reads them from a GreenDots server (`greendots.server`, by default
`http://localhost:7357`, the Fedora package's).

- **Runs** in the GreenDots sidebar: projects, their runs, and each run's failed tests and session logs.
- **Open a test** at its definition by clicking it, or its **log** in a tab that follows new lines.
- **Watch** a run (the eye button) to get a notification when it starts failing and when it finishes, its progress in
  the status bar, and its failures in Problems, at the line that failed.
- Runs of the projects in `greendots.watchProjects` are watched as soon as they start.
- **Matrix** opens the run's page inside VS Code; the context menu opens anything in the browser.
