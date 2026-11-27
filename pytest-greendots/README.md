# pytest-greendots

The pytest plugin of [GreenDots](../README.md): records each run's plan, a live status stream per worker and complete
per-test logs, for the GreenDots web app to show as a live test matrix.

```bash
pip install ./greendots ./pytest-greendots
pytest --greendots=/var/opt/greendots/my-project/$(date +%Y-%m-%d_%H-%M-%S)
```

Or `pytest --greendots-root=/var/opt/greendots --greendots-project=my-project` (or the `greendots_root` and
`greendots_project` ini options), which writes each run to `<root>/<project>/<commit>-<n>`, by the commit it tests and
a count, or by its time outside git.
