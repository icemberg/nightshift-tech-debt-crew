# Tirion results

What `tirion --format result-json` prints, so a test can prove that our schema matches the real tool
(docs/TESTING.md §5.5). Session and process ids are replaced.

| File | Where it comes from |
|---|---|
| `completed.json` | **Recorded** on 2026-12-18: one real run with `claude-haiku-5-5` that removed an unused variable in a throwaway repository |
| `not-started.json` | **Recorded** on 2026-12-18: a run that stopped on a wrong provider profile, before any model request |
| `refused.json` | **Edited by hand** from `completed.json`, after Tirion's docs (`stop_reason: refusal`). Replace it with a real one when there is one. |
| `timed-out.json` | **Edited by hand** from `completed.json`, after Tirion's docs (`--timeout` writes a result, then exits with 143). Replace it with a real one when there is one. |
