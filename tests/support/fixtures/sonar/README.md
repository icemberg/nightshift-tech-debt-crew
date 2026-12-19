# Recorded SonarQube Cloud responses

Real answers of `https://sonarcloud.io` for this repository's own project, recorded on 2026-12-18, so
a test can prove that our schemas match the real API (docs/TESTING.md §5.5). No token was sent.

People, accounts, issue keys, hashes and UUIDs are replaced; nothing else is changed, except where
the table says so.

| File | Request |
|---|---|
| `issues-search.json` | `api/issues/search?componentKeys=…&organization=…&p=1&ps=4` |
| `component-show.json` | `api/components/show?component=…`, recorded on 2026-12-19 |
| `pull-requests-list.json` | `api/project_pull_requests/list?project=…`, cut to two pull requests |
| `project-status-passed.json` | `api/qualitygates/project_status?projectKey=…&pullRequest=9` |
| `project-status-failed.json` | **Edited by hand**: no pull request has failed the gate yet, so this is the passed answer with one condition set to fail. Replace it with a real one when there is one. |

To record again, request the same URLs, replace the same values and update the date.
