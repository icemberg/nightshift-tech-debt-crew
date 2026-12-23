<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.svg">
  <img alt="Tech Debt Night Crew: a crew of AI agents that pays down tech debt while you sleep" src="docs/assets/banner-light.svg">
</picture>

**Four AI agents take SonarQube issues from a Java repository, fix them one at a time, and leave you tested pull
requests and a short report in the morning.**

[![CI](https://github.com/icemberg/nightshift-tech-debt-crew/actions/workflows/ci.yml/badge.svg)](https://github.com/icemberg/nightshift-tech-debt-crew/actions/workflows/ci.yml)
[![Quality gate](https://sonarcloud.io/api/project_badges/measure?project=icemberg_nightshift-tech-debt-crew&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=icemberg_nightshift-tech-debt-crew)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node.js 22.18+](https://img.shields.io/badge/node-22.18%2B-339933.svg)

> **Two real nights:** 15 h 24 min alone, 60 issues, 55 pull requests ready for review, $0.11 billed.

[Watch the demo](https://youtu.be/maqDG9LghlM) · [First cut of the demo, night one only](https://youtu.be/qJxP3sBOjnk) · [Quick start](#quick-start) · [How it works](#how-it-works) · [What it survives](#what-it-survives) · [Known limits](#known-limits)

[![Watch the demo](https://img.youtube.com/vi/maqDG9LghlM/maxresdefault.jpg)](https://youtu.be/maqDG9LghlM)

## Why

Most tech debt is small, clear and never urgent, so nobody gets to it. A model can fix much of it, but nobody should
merge what a model wrote on trust. Tech Debt Night Crew keeps the two apart: **the model chooses, the code guarantees.** Agents
decide what to try and how to explain it. Plain, tested code decides what is allowed, what passed and what it cost.

## How it works

Code runs the night and calls the agents. Tirion writes each fix, and nothing counts until the tests and SonarQube agree.

```mermaid
flowchart TB
  sonar["1. SonarQube Cloud<br/>open issues of your repository"]
  subgraph machine["Your machine"]
    crew["2. The crew<br/>shift loop and four Omega agents"]
    tirion["3. Tirion<br/>writes the fix"]
    docker["4. Docker sandbox<br/>runs the tests, no network"]
    state[("Ledger and run log<br/>every task, event and cost")]
    crew <-->|one issue, then the diff| tirion
    crew <-->|exact commit, then the verdict| docker
    crew --- state
  end
  github["5. GitHub<br/>a branch and a pull request"]
  gate["6. SonarQube quality gate<br/>on that exact commit"]
  report["7. Morning report<br/>ready, needs you, what went wrong"]
  you(["You review and merge"])
  sonar -->|safe candidates| crew
  crew -->|verified fix| github
  github -->|analysis| gate
  gate -->|passed or failed| report
  report --> you
```

### One issue, from the queue to the report

Each issue goes through this alone, on a branch of its own. A failed fix gets at most one handoff back to the Fixer.

```mermaid
sequenceDiagram
  participant Sc as Scout
  participant F as Fixer
  participant T as Tirion
  participant C as Code
  participant V as Verifier
  participant S as SonarQube
  participant G as GitHub
  participant R as Reporter
  C->>S: Which allowed issues are open?
  C->>Sc: Safe candidates
  Sc->>C: queue_task, with a brief
  C->>F: Issue, brief, history of the rule
  F->>C: fix_issue, with a precise task
  C->>T: Task, without commands or network tools
  T-->>C: Changed files
  C->>C: Policies check the diff, then commit
  F->>C: describe_fix, for the reviewer
  C->>V: Verify this fix
  V->>C: verify_fix
  C->>C: Tests of a clean checkout in Docker
  C->>G: Push the branch, open the pull request
  G->>S: Analysis of the pull request
  S-->>C: Quality gate for this exact commit
  alt Gate passed
    C->>C: Task is READY
  else Tests or gate failed
    V->>F: Hand back once, with a diagnosis
  end
  C->>R: The numbers of the night
  R->>C: publish_report, in its own words
```

### The life of a task

A task moves only along these lines. Any other step is an error, and a test compares this picture with the code.

```mermaid
stateDiagram-v2
  [*] --> QUEUED
  QUEUED --> FIXING: start_fix
  QUEUED --> SKIPPED: skip
  QUEUED --> NEEDS_HUMAN: escalate
  FIXING --> FIXED: fix_committed
  FIXING --> RETRYABLE: fix_failed
  FIXING --> SKIPPED: limits_exceeded
  FIXING --> NEEDS_HUMAN: escalate
  FIXED --> FIXED: fix_described
  FIXED --> AWAITING_GATE: pr_opened
  FIXED --> RETRYABLE: tests_failed
  FIXED --> NEEDS_HUMAN: escalate
  AWAITING_GATE --> READY: gate_passed
  AWAITING_GATE --> RETRYABLE: gate_failed
  AWAITING_GATE --> NEEDS_HUMAN: gate_timed_out
  AWAITING_GATE --> NEEDS_HUMAN: escalate
  RETRYABLE --> QUEUED: retry
  RETRYABLE --> NEEDS_HUMAN: escalate
  READY --> MERGED: merged
  READY --> NEEDS_HUMAN: escalate
```

## The crew

Every agent has two tools and no others. A tool checks its input against a strict schema and calls one use case.

| Agent | What it does | Input | Tools | Output | What code enforces, whatever the model says | Model and prompt |
|---|---|---|---|---|---|---|
| **Scout** | Picks the order of the work | Issues that already passed the safety policy, and how each rule went tonight | `list_candidates`, `queue_task` | A queue, with a brief for each issue | Only listed issues, at most 3 per round and 10 per night by default. If it queues nothing, code does | `SCOUT_MODEL`, prompt version 3 |
| **Fixer** | Writes the task for Tirion, then explains the fix | One issue, its brief, earlier feedback, and the history of its rule | `fix_issue`, `describe_fix` | One attempt, and the words of the pull request | Policies on the real diff, the number of attempts, the cost, and inert text on GitHub | `FIXER_MODEL`, prompt version 4 |
| **Verifier** | Reads why something failed, and decides: again, or a human | One fix, and the history of its rule | `verify_fix`, `mark_needs_human` | A verdict from code, or a reason for a person | Tests and gate decide what passed. One handoff back. A claim that SonarQube is wrong is marked unverified | `VERIFIER_MODEL`, prompt version 2 |
| **Reporter** | Says what the numbers cannot | The summary that code made | `night_summary`, `publish_report` | At most 600 characters | Every number, name and link comes from the ledger and the log. Its text may hold no digits or file names | `REPORTER_MODEL`, prompt version 2 |

You choose the model of each agent. On both nights all four ran on `aicredits:anthropic/claude-haiku-5.5`.

## Safety

A fix has to pass every stage. The first one it fails sends it back, skips it or hands it to a person.

```mermaid
flowchart TB
  diff["Tirion's diff"] --> hidden["Hidden changes undone<br/>git settings, ignored files"]
  hidden --> policies["Policies<br/>size, paths, no gaming,<br/>near the issue"]
  policies --> checkout["Clean checkout<br/>of the exact commit"]
  checkout --> tests["Sandbox tests<br/>no network, no fewer tests"]
  tests --> gate["SonarQube gate<br/>on this commit"]
  gate --> human(["A person reviews<br/>and merges"])
  policies -.->|refused| stop(["Retry, skip<br/>or a human"])
  tests -.->|failed| stop
  gate -.->|failed| stop
```

- **Never touched:** vulnerabilities, blockers, anything with a security impact, build and CI files, and the default branch.
- **No gaming:** a fix may not add a suppression, disable or remove a test, or change a value that a test expects.
- **Nothing merges by default.** `AUTO_MERGE=true` allows it, and then only for the commit whose gate passed.

<details>
<summary>The security model in more detail</summary>

- **Text from outside is data.** Issue messages, code, test output and Tirion's answers reach a model only in labelled,
  shortened blocks that they cannot close. On GitHub, mentions, links and HTML from them are dead text.
- **Tools are the boundary, not instructions.** No tool can push to the default branch, merge without a passed gate or
  read a secret. A [test night](tests/security/crew.test.ts) runs the whole crew with a model that obeys every injected order.
- **Tirion** works without shell, web, browser and MCP tools. A request for more permission ends the run.
- **The sandbox** has no network, no capabilities, a read-only root and a user that is not root. It sees the checkout and
  the Maven files, and can also write the test reports to a temporary folder. Nothing else of your machine is there.
- **Secrets** come from the environment only. They are never in a prompt or a child process, and are removed from every log.
- **GitHub** is reached with the sign-in that `gh` already has. The crew never sees that token.

More in [ARCHITECTURE.md](docs/ARCHITECTURE.md), sections 14 and 17.

</details>

## What it survives

A kill costs at most the step in progress. The ledger knows what is done, and the durable run knows the last saved turn.

```mermaid
flowchart TD
  kill["Crash, kill or power cut"] --> lock{"Does a shift answer<br/>on the lock?"}
  lock -->|yes| leave["Leave it alone"]
  lock -->|no| clean["End the leftover Tirion and container,<br/>put git's settings back"]
  clean --> ledger["Read the ledger:<br/>which task, which step"]
  ledger --> durable["Resume the durable run<br/>from its last saved turn"]
  durable --> done{"Is this step<br/>done already?"}
  done -->|yes| reuse["Use the same commit<br/>and pull request"]
  done -->|no| run["Do it now"]
  reuse --> next["Go on with the night"]
  run --> next
```

| What happens | What the crew does | Proof |
|---|---|---|
| It is killed in the middle of a fix | Resumes with one commit and one pull request | [test](tests/integration/bootstrap/shift-crash.test.ts) |
| Tirion outlives the crew that started it | Ends it and undoes its git settings before any git command | [test](tests/integration/bootstrap/resume.test.ts) |
| The network or a service goes down | Waits, then goes on with the same work, without using an attempt | [test](tests/agents/outage.test.ts) |
| Docker stops | Waits until it is back, and keeps the fix | [test](tests/integration/bootstrap/shift.test.ts) |
| A service limits the rate | Waits as long as it was asked to | [test](tests/unit/application/rate-limits.test.ts) |
| Two shifts start at once | Exactly one gets the lock | [test](tests/integration/lock/file-shift-lock.test.ts) |
| The same task crashes it again and again | Gives that task to a human after two resumes | [test](tests/agents/shift.test.ts) |
| The model wallet runs empty | Parks the task and reports; the next shift goes on | [test](tests/integration/bootstrap/shift-aicredits.test.ts) |
| A model is fully compromised | The code still holds the limits its tests cover | [test](tests/security/crew.test.ts) |

## Two real nights

The crew worked on a fork of [JFreeChart](https://github.com/icemberg/jfreechart/pulls), with nobody watching.

| Result | Night one (2026-12-21) | Night two (2026-12-22, the current version) | Both |
|---|---|---|---|
| Ran unattended | 7 h 54 min | 7 h 30 min | 15 h 24 min |
| Scout rounds | 16, 1 of them lost | 15 | 31, 1 of them lost |
| Outages waited out | none | 1, 47 s | 1, 47 s |
| Issues taken | 45 | 15 | 60 |
| Ready, tests and quality gate passed | 40 | 15 | 55 |
| Handed to a human | 5 | 0 | 5 |
| Merged | 0 | 0 | 0 |
| Billable cost | $0.07 | $0.04 | $0.11 |
| Cost covered by a Tirion subscription | $5.09 | $1.43 | $6.53 |

**What it got wrong on night one.** Three of the 40 pull requests changed an expected value in a test, and the checks of that night missed it. The crew now refuses such a fix. Night one's [log](runs/2026-12-21/events.jsonl), [report](runs/2026-12-21/morning-report.md) and [page](runs/2026-12-21/morning-report.html), built afterwards, are here.

Below is the page the crew wrote by itself at the end of night two. GitHub shows the [page](runs/2026-12-22/morning-report.html) as source, so download it to read it.

[![The morning report of night two: nothing to decide, 15 pull requests to review, the numbers and the night](docs/assets/morning-report.png)](runs/2026-12-22/morning-report.html)

### What changed between the nights

- A 47-second internet outage was waited out with no attempt lost, where night one lost a Scout round to the network.
- Every pull request explains the issue, the risk and the change: the Fixer described all 15 fixes.
- The page and the Discord message came by themselves at 06:00, when the shift ended.
- Night one's three changes of expected values are now refused, and night two's pull requests have none.
- The nights had different issues: night two took no `java:S9363`, the rule of all five hand-overs of night one, so its 0 handed to a human is not a like-for-like comparison.

## Quick start

You need Node.js 22.18+, git, Docker, [Tirion](https://www.tirioncode.com/) and the GitHub CLI, signed in with `gh auth login`.
The target is a Java and Maven repository of yours that SonarQube Cloud has analysed.

```sh
npm ci
cp .env.example .env              # then fill it in: every setting is explained there
npm start -- prefetch             # the image and the Maven files for the offline sandbox
npm start -- doctor               # one line per check
npm start -- scout --dry-run      # what it would pick; changes nothing
npm start -- shift --dry-run      # a full night that pushes nothing, but pays for models and Tirion
npm start -- shift                # the real night
```

Keep the machine awake and Docker running. In the morning, open `runs/<date>/morning-report.html`.

## Commands

Run each one as `npm start -- <command>`.

| Command | What it does |
|---|---|
| `doctor` | Checks the tools, settings, keys, target repository, SonarQube and folders |
| `prefetch` | Fetches the pinned image and the Maven files. Repeat it when the target's dependencies change |
| `scout --dry-run` | Lists the issues the crew would take now, and why it leaves the others |
| `shift` | Runs the night until `SHIFT_END_TIME`, then writes the report |
| `shift --dry-run` | The same work and cost, but it pushes nothing and opens no pull request |
| `stop` | Stops the running shift, exactly as Ctrl+C does |
| `resume` | Goes on with a shift that a crash or a restart cut short, never with one you stopped |
| `autostart install` | Lets Windows run `resume` every 5 minutes, without a window. Also `remove` and `status`. On Linux it prints a cron line |
| `report [YYYY-MM-DD]` | Shows the numbers of a night |
| `report YYYY-MM-DD --html` | Builds the page of an earlier night again from its log and ledger |
| `report YYYY-MM-DD --discord` | Sends the Discord message of an earlier night, once |
| `describe-prs --night YYYY-MM-DD` | Shows how today's text would describe that night's pull requests. Only `--apply` writes it, and only while no shift runs |

<details>
<summary>Stopping, resuming and trying an issue again</summary>

- **Stopped by you** (Ctrl+C or `stop`): start `shift` again, and it goes on where it stopped.
- **Cut short** (crash, kill, restart): `shift` goes on, and so does `resume`, but only on mains power with the internet and Docker up. It gives up after 6 resumes in one night.
- **Try a published issue again:** close its pull request and delete its `nightshift/<issue key>` branch.
- **An issue that went to a human** stays out until SonarQube updates it.
- **A rule whose fixes fail twice in a row** is left out for the rest of the night, and the report says so.
- **An empty aicredits wallet** ends the shift with a report. Top up and start it again before `SHIFT_END_TIME`.

</details>

## Configuration

All settings are environment variables. [.env.example](.env.example) explains each one, and `doctor` checks them.

<details>
<summary>Every setting and its default</summary>

| Setting | Default | Meaning |
|---|---|---|
| `TARGET_REPO_PATH` | required | Absolute path of the clone to work on |
| `TARGET_REPO_SLUG` | required | Its GitHub `owner/repo` |
| `TARGET_DEFAULT_BRANCH` | `main` | The branch the crew never pushes to |
| `MAVEN_REPO_LOCAL` | with `docker`: required | Folder of the Maven files, read-only for the tests |
| `RUNS_DIR` | `runs/` | Logs and reports, one folder per night |
| `STATE_DIR` | `.nightshift/` | Ledgers, the lock and other state |
| `TEST_SANDBOX` | `docker` | `local` runs the tests on your machine, with your rights |
| `SONAR_TOKEN` | required | Secret of SonarQube Cloud |
| `SONAR_ORGANIZATION` | required | Organization key |
| `SONAR_PROJECT_KEY` | required | Project key of the target |
| `ALLOWED_RULES` | required | The rules the crew may fix |
| `ALLOWED_TYPES` | `CODE_SMELL,BUG` | Vulnerabilities are always refused |
| `MAX_SEVERITY` | `MINOR` | Up to `CRITICAL`; blockers are always refused |
| `MAX_EFFORT_MINUTES` | `30` | Largest effort estimate of an issue |
| `MAX_FILES_PER_FIX` | `3` | Most files a fix may change |
| `MAX_LINES_PER_FIX` | `50` | Most lines a fix may change |
| `EXCLUDED_PATHS` | none | Paths the crew never touches |
| `MAX_TASKS_PER_NIGHT` | `10` | Most issues in one night |
| `MAX_TASKS_PER_SCOUT` | `3` | Most issues in one Scout round |
| `MAX_ATTEMPTS_PER_TASK` | `2` | Attempts before a human gets the issue |
| `TIRION_TIMEOUT_SECONDS` | `900` | Longest Tirion run |
| `TIRION_MAX_MODEL_REQUESTS` | `50` | Most model requests of one Tirion run |
| `TIRION_MAX_USD_PER_REQUEST` | `0.005` | Price of a request when a run does not say what it cost |
| `MAX_RUN_USD` | `2` | Billable budget of the night |
| `GATE_TIMEOUT_MINUTES` | `10` | Longest wait for the quality gate |
| `MAX_CONSECUTIVE_FAILURES` | `3` | Failures in a row that end the night |
| `MAX_UNTRUSTED_TEXT_CHARS` | `4000` | Most outside text in one block of a prompt |
| `SHIFT_END_TIME` | `06:00` | When it stops taking new work, local time |
| `SCOUT_INTERVAL_MINUTES` | `30` | Least time between Scout rounds |
| `AUTO_MERGE` | `false` | Merge what passed everything |
| `DISCORD_WEBHOOK_URL` | optional | Secret. Gets one message per night that pings nobody |
| `SCOUT_MODEL` | required | `vendor:model` |
| `FIXER_MODEL` | required | `vendor:model` |
| `VERIFIER_MODEL` | required | `vendor:model` |
| `REPORTER_MODEL` | required | `vendor:model` |
| `OPENAI_API_KEY` | with `openai` models | Secret |
| `ANTHROPIC_API_KEY` | with `anthropic` models | Secret |
| `GEMINI_API_KEY` | with `gemini` models | Secret |
| `DEEPSEEK_API_KEY` | with `deepseek` models | Secret |
| `DASHSCOPE_API_KEY` | with `qwen` models | Secret |
| `ZAI_API_KEY` | with `zai` models | Secret |
| `SARVAM_API_KEY` | with `sarvam` models | Secret |
| `GROQ_API_KEY` | with `groq` models | Secret |
| `MISTRAL_API_KEY` | with `mistral` models | Secret |
| `AICREDITS_API_KEY` | with `aicredits` models | Secret |
| `MODEL_PRICES` | required | Price of each model, so that the budget holds |
| `FIXER_TIRION_PROFILE` | optional | Provider profile of Tirion |
| `FIXER_TIRION_MODEL` | optional | Model of Tirion |

</details>

## Architecture

Imports point inwards only, and the linter enforces it. The rules about safety need no network, disk or model to be tested.

```mermaid
flowchart TD
  bootstrap["bootstrap<br/>commands, and the only place that builds adapters"]
  agents["agents<br/>Omega agents, tools, shift loop"]
  infrastructure["infrastructure<br/>Tirion, SonarQube, git, GitHub, Docker, files"]
  application["application<br/>use cases, safe to run twice"]
  domain["domain<br/>states, policies and ports, no input or output"]
  bootstrap --> agents
  bootstrap --> infrastructure
  agents --> application
  infrastructure --> application
  infrastructure -->|implements ports| domain
  application --> domain
```

Read [ARCHITECTURE.md](docs/ARCHITECTURE.md) for the layers, ports, agents, recovery, security and trade-offs, [TESTING.md](docs/TESTING.md) for what each suite proves, [BUILD_PLAN.md](docs/BUILD_PLAN.md) for the steps in which it was built and what comes next, and [AGENTS.md](AGENTS.md) for the rules every coding agent follows here.

## Tests

More than 2,900 tests run on scripted models, fake tools, real git and real processes. CI runs them on Ubuntu and Windows.

```sh
npm run check        # format, lint, types and all suites, with coverage floors
```

- **Guardrails:** every safety rule has tests that try to break it.
- **Red team:** every case of an injection corpus goes through a whole night with a model that obeys it.
- **Contracts:** each fake and its real adapter pass the same suite.
- **This page:** its links, settings, states, tools, commands and results are [checked against the code](tests/integration/docs/readme.test.ts).

## Known limits

- It works on Java with Maven, SonarQube Cloud and GitHub only.
- It has run two real nights, the second on the current version. Two nights on one repository prove little about others.
- The check for weakened tests reads Java line by line, so an unusual layout can escape it. Read each pull request.
- The number of tests that ran comes from report files that the code under test could write, so a hostile fix could fake it.
- An agent cannot look up facts. It marks what it could not check, and a person has to.
- The sandbox has no display, so tests that need one may be skipped. List the code they cover in `EXCLUDED_PATHS`.
- `autostart` works only while you are signed in.
- After a crash while the Discord message is sent, it is not sent again, so a night can go without one.
- A measured evaluation of the agents is not built yet.

## Built with

- **[Tirion](https://www.tirioncode.com/)**, Sonar's coding agent, wrote this project and writes every fix of the crew.
- **[SonarQube Cloud](https://www.sonarsource.com/products/sonarqube/cloud/)** finds the issues and judges every fix, and this repository too.
- **[Omega](https://github.com/future-agi/omega)**, Future AGI's agent framework, runs the four agents and resumes them after a crash.
- **[aicredits](https://aicredits.in)** served the models of the agents on both nights.
- **Claude** (Anthropic) helped with planning and review.

## Acknowledgements

Thank you to **Sonar** for Tirion and SonarQube, and to **Future AGI** for Omega.

## License

[MIT](LICENSE)
