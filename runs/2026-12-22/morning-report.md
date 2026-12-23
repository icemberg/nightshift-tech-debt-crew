# Tech Debt Night Crew report, 2026-12-22

## Needs a human

Nothing.

## What went wrong

- **1 outage, 47 s:** 17:10 UTC for 47 s (internet).

## Ready for review

- [#42](https://github.com/icemberg/jfreechart/pull/42) fix(package.html): add lang attribute to html element in package.html \[Web:S5254\]
- [#43](https://github.com/icemberg/jfreechart/pull/43) fix(Minute): make Minute equals also compare the day \[java:S9362\]
- [#44](https://github.com/icemberg/jfreechart/pull/44) fix(TimeSeriesCollection): drop workingCalendar from TimeSeriesCollection hashCode \[java:S9362\]
- [#45](https://github.com/icemberg/jfreechart/pull/45) fix(package.html): add lang attribute to html element in package.html \[Web:S5254\]
- [#46](https://github.com/icemberg/jfreechart/pull/46) fix(DefaultTableXYDataset): drop xPoints from DefaultTableXYDataset hashCode \[java:S9362\]
- [#47](https://github.com/icemberg/jfreechart/pull/47) fix(package.html): add lang attribute to html element in package.html \[Web:S5254\]
- [#48](https://github.com/icemberg/jfreechart/pull/48) fix(DefaultWindDataset): compare wind item x values with Double.compare \[java:S9148\]
- [#49](https://github.com/icemberg/jfreechart/pull/49) fix(XYCoordinate): compare XYCoordinate values with Double.compare \[java:S9148\]
- [#50](https://github.com/icemberg/jfreechart/pull/50) fix(XYCoordinate): compare XYCoordinate x values with Double.compare \[java:S9148\]
- [#51](https://github.com/icemberg/jfreechart/pull/51) fix(XYCoordinate): compare XYCoordinate y values with Double.compare \[java:S9148\]
- [#52](https://github.com/icemberg/jfreechart/pull/52) fix(XYCoordinate): compare XYCoordinate y values with Double.compare \[java:S9148\]
- [#53](https://github.com/icemberg/jfreechart/pull/53) fix(XYDataItem): compare XYDataItem x values with Double.compare \[java:S9148\]
- [#54](https://github.com/icemberg/jfreechart/pull/54) fix(package.html): add lang attribute to html element in package.html \[Web:S5254\]
- [#55](https://github.com/icemberg/jfreechart/pull/55) fix(overview.html): add lang attribute to html element in overview.html \[Web:S5254\]
- [#56](https://github.com/icemberg/jfreechart/pull/56) fix(XYDataItem): compare XYDataItem x values with Double.compare \[java:S9148\]

## The night

| | |
|---|---|
| Tasks | 15 |
| READY | 15 |
| Started | 2026-12-22 17:00 UTC |
| Ended | 2026-12-23 00:30 UTC |
| Duration | 7 h 30 min |
| Scout rounds | 15 |
| Waited for an outage or a rate limit | 47 s in 1 wait |

## Spend

| | |
|---|---|
| Spend, full estimate | $1.4750 |
| Spend covered by a subscription | $1.4342 |
| Spend, billable | $0.0408 |

## What happened

Written by the Reporter. Everything above comes from the ledger and the run log.

No issue needs a fix from you this morning. The one decision left is review: every pull request from the night is ready and waits for a person to review it before anything is merged. Tests and the quality gate passed on all of them, but nothing has been merged yet. The night was calm and ran as planned, with no crashes and no failed fixes.

## Crew

- scout: aicredits:anthropic/claude-haiku-5.5, prompt version 3
- fixer: aicredits:anthropic/claude-haiku-5.5, prompt version 3
- verifier: aicredits:anthropic/claude-haiku-5.5, prompt version 2
- reporter: aicredits:anthropic/claude-haiku-5.5, prompt version 2
