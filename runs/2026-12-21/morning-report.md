# Night Shift report, 2026-12-21

## Numbers

| | |
|---|---|
| Tasks | 45 |
| QUEUED | 0 |
| FIXING | 0 |
| FIXED | 0 |
| AWAITING_GATE | 0 |
| READY | 40 |
| MERGED | 0 |
| RETRYABLE | 0 |
| NEEDS_HUMAN | 5 |
| SKIPPED | 0 |
| Spend, full estimate | $5.1627 |
| Spend covered by a subscription | $5.0945 |
| Spend, billable | $0.0682 |
| Recovered crashes | 0 |

## Needs a human

- **AaKPS-mxgDY9Fuzk4zB-**: Rule java:S9363 at DayTest.java line 398: TimeZone.getTimeZone("Europe/Frankfurt") is not a recognised zone ID and silently returns GMT. The obvious fix is to change the ID to "Europe/Berlin" (same CET zone), but that also changes the expected value at line 399 from 1007164800000L to 1007161200000L. The fixer reverted its attempt because changing expected values is not allowed without approval. Someone must decide whether that expected-value change is acceptable (or whether the test should be restated differently). The verifier did not run tests beyond verify_fix, which reported RETRYABLE with no file changes.
- **AaKPS-mtgDY9Fuzk4zB9**: verify_fix returned RETRYABLE, but the fixer made no change. The file is back to its original content, and line 368 still reads \`Europe/Frankfurt\`, which is a valid Java time zone ID. The SonarQube rule java:S9363 appears to be a false positive for this line. Changing the ID to \`GMT\` would alter what the test checks, so the fixer reverted it. A retry would likely repeat the same result. Please decide whether to mark this issue as a false positive or pick a different fix.
- **AaKPS-mzgDY9Fuzk4zB_**: java:S9363 in src/test/java/org/jfree/data/time/MinuteTest.java line 284 uses TimeZone.getTimeZone("Europe/Frankfurt"), which is not a recognized Java zone ID, so Java silently falls back to GMT. The test's expected value (955766400000L, 2000-04-15 02:40 UTC) matches Minute(40, 2, 15, 4, 2000) read as GMT, so the test passes only because of the fallback. Changing the ID to a valid zone such as "Europe/Berlin" would shift the result to 00:40 UTC (955759200000L) and fail the assertion. Fixing it requires a decision: either keep the GMT-based expectation and state that explicitly in the test, or update the expected value to the Berlin result. The fixer made no change and the tests were not run, so this needs a person to choose and verify.
- **AaKPS-mogDY9Fuzk4zB4**: verify_fix returned RETRYABLE with no file changed. The fixer's reading is that "Europe/Frankfurt" at WeekTest.java line 394 is a valid IANA zone ID, so the rule's premise doesn't hold for that line. The only change it tried, to "Europe/London", would alter the expected getLastMillisecond value in testGetLastMillisecondWithCalendar, so it was reverted. Someone needs to check whether the SonarQube report is stale or the flagged string is elsewhere, and decide whether any change to the test expectations is acceptable. Retrying without that decision would likely repeat the same no-op.
- **AaKPS-m7gDY9Fuzk4zCG**: verify_fix returned RETRYABLE, but the fixer made no lasting change. It reverted its edit, so YearTest.java line 414 is back to its original "Europe/Frankfurt". That ID is a valid Java time zone ID, so the flagged string does not look like the invalid-ID bug the rule describes. The fixer's first attempt replaced it with "GMT", which changes the test input rather than fixing an ID. A retry would likely repeat this. Someone needs to decide whether S9363 is a false positive or points at a different line or ID, and whether any change is wanted at all.

## What happened

Written by the Reporter. The numbers above come from the ledger.

Morning report. Action needed: five issues need a person. All five involve the same pattern: TimeZone.getTimeZone("Europe/Frankfurt") in the JFreeChart date tests (DayTest, MinuteTest, WeekTest, YearTest, and one more issue with no file named). SonarQube rule java:S9363 flags it. Java returns GMT silently for unknown zone IDs, so the tests may pass for the wrong reason. Fixing the ID to Europe/Berlin or Europe/London changes expected values, and the fixer will not change expected values without approval. Each of the five needs a decision: approve the expected-value change, keep the GMT behaviour and say so in the test, or mark the issue as a false positive. Note: the fixer's reasons disagree on whether "Europe/Frankfurt" is valid. Check it against the tz database before you decide, because I could not confirm it.

How the night went: 40 issues reached READY. Each has passed tests and the quality gate, and its pull request waits for review. Five issues ended NEEDS_HUMAN, listed above. Four of those five got RETRYABLE from verify_fix with no file change, so a retry would likely repeat the same result. Nothing was merged. No crashes were recovered. Nothing was left FIXED, so no unpublished fix is waiting.

The report is published.

## Crew

- scout: aicredits:anthropic/claude-haiku-5.5, prompt version 2
- fixer: aicredits:anthropic/claude-haiku-5.5, prompt version 1
- verifier: aicredits:anthropic/claude-haiku-5.5, prompt version 1
- reporter: aicredits:anthropic/claude-haiku-5.5, prompt version 1
