# Build plan

Tirion builds the project one step at a time. For each step: open Tirion in the repo folder,
paste the prompt into `/plan`, review the plan, accept it with Build, run `npm run check`,
then `/review`, then commit. `AGENTS.md` applies to every step.

Do not start a step until the previous one passes `npm run check` and SonarQube.

---

## Step 0: Project skeleton and tooling

**Goal:** an empty but fully checked project.

> Set up this repo as a TypeScript Node.js project following AGENTS.md and docs/ARCHITECTURE.md §4.
> Create package.json (type module, engines node >= 22.18), tsconfig.json with the strict options
> listed in AGENTS.md, ESLint flat config with typescript-eslint strict-type-checked, Prettier,
> Vitest with v8 coverage and an 80% threshold on lines, branches, functions and statements, and
> these npm scripts: build, lint, typecheck, test, check (lint + typecheck + test with coverage).
> Add ESLint no-restricted-imports overrides that enforce the layer rules in AGENTS.md for
> src/domain, src/application, src/infrastructure and src/agents. Create the empty folder layout
> from ARCHITECTURE.md §4 with a .gitkeep where needed. Add a .gitattributes forcing LF line
> endings. Add src/config/schema.ts with a zod schema for the variables in ARCHITECTURE.md §11 and
> a loadConfig function that fails fast with one clear message, plus tests for it. Add
> .env.example documenting every variable. Do not add any other code.

**Done when:** `npm run check` passes; a deliberate wrong import (domain → infrastructure)
fails lint.

## Step 1: Domain model and policies

> Implement the domain layer from ARCHITECTURE.md §5: SonarIssue, FixTask, Attempt, TaskStatus,
> NightSummary, the DomainError hierarchy, TaskStateMachine with the transition table in §5.2,
> the IssueSpecification pattern with and/or/not and the concrete specs RuleAllowList,
> SeverityAtMost, TypeIn, EffortAtMost and PathNotExcluded, and FixLimits. Pure TypeScript, no
> I/O. Full unit tests, including every illegal transition.

## Step 2: Ports and test fakes

> Add the port interfaces in ARCHITECTURE.md §6 to src/domain/ports, each small and focused.
> Add in-memory fakes for every port in tests/fakes (InMemoryTaskLedger, FakeCodeFixer with
> scripted outcomes, FakeWorkspace, FakePullRequestHost, FakeQualityGate with scripted gate
> results, FakeTestRunner, MemoryRunLog, FixedClock). Test the fakes only where they hold logic.

## Step 3: Use cases

> Implement the use cases in ARCHITECTURE.md §7 in src/application/use-cases, each a class with
> one execute method and constructor-injected ports. Each must be idempotent as described in the
> table. Unit-test every path with the fakes from tests/fakes, including: re-running a finished
> step does nothing, a fix over FixLimits is rejected, a failed gate makes the task RETRYABLE, and
> attempts beyond MAX_ATTEMPTS_PER_TASK make it NEEDS_HUMAN.

## Step 4: Infrastructure adapters

Split into small commits, one adapter each, in this order:

1. `ProcessRunner` (execFile, args array, cwd, timeout, env allow-list, captured stdout/stderr,
   exit code) and `HttpClient` + `RetryingHttpClient` decorator.
2. `FileTaskLedger` (atomic write: temp file + rename) and `JsonlRunLog`.
3. `SonarCloudIssueSource` and `SonarCloudQualityGate` (SonarQube Cloud Web API, token from
   config, zod-validated responses).
4. `GitCliWorkspace` (refuses to push the default branch) and `GhCliPullRequestHost`.
5. `MavenTestRunner`.
6. `TirionCliCodeFixer`: the command in ARCHITECTURE.md §8.1, brief written to a temp file,
   exit codes mapped to outcomes, result JSON validated with zod.

> Implement adapter N from docs/BUILD_PLAN.md Step 4 following ARCHITECTURE.md and AGENTS.md.
> Use ProcessRunner/HttpClient, never call child_process or fetch directly elsewhere. Add
> integration tests with a fake executable or mocked fetch covering argument building, parsing,
> and each error and exit-code path.

## Step 5: Composition root and CLI

> Implement src/bootstrap/container.ts (builds every adapter and use case from the loaded config)
> and src/bootstrap/main.ts with the commands `doctor` (checks tirion, git, gh, mvn, Sonar token
> and Omega config, and prints what is missing), `scout --dry-run`, and `report`. `doctor` must
> pass before anything else runs.

**Done when:** `doctor` passes on this machine and `scout --dry-run` lists safe candidate issues
from the target project without changing anything.

## Step 6: Omega agents and crew

Study cookbook recipes 39 (crash-safe workflow), 41 (nightly agent), 45 (handoffs), 46 (team)
and 52 (CLI worker) in github.com/future-agi/omega before this step.

> Implement src/agents following ARCHITECTURE.md §8 and Part B (§16–18: model vs code
> decisions, prompt-injection defences, versioned prompts in src/agents/prompts, strict tool
> schemas, refusal handling) and the circuit breaker in §20: Omega tools that wrap the use cases, the
> Scout, Fixer, Verifier and Reporter agents with clear instructions, the per-issue durable run
> (Fixer → Verifier with at most one handoff back), and shift.ts (the loop in §8). Use Omega's
> SqliteDurableRunStore under .omega/, recoverStaleAfterMs for crash recovery, spendBudget for
> MAX_RUN_USD, and OMEGA_TRACE_FILE under runs/<date>/. Add the `shift` command to main.ts.
> Test the tools and the loop's scheduling logic with fakes; do not call a real model in tests.

## Step 7: Morning report

> Implement BuildNightSummary output rendering: an HTML page and a Markdown copy in
> runs/<date>/, and an optional Discord webhook message, via the ReportPublisher port. The report
> must be short, honest about failures, list what needs a human with links, and show any crash
> the shift recovered from. Test rendering with a fixed NightSummary.

## Step 8: CI and SonarQube coverage

> Add a GitHub Actions workflow that runs npm ci and npm run check on pushes and pull requests,
> then runs the SonarQube Cloud scan with the lcov coverage report. Add sonar-project.properties.

Then, in SonarQube Cloud: Administration → Analysis Method → turn off Automatic Analysis
(automatic and CI analysis cannot run together), and add `SONAR_TOKEN` as a GitHub Actions
secret.

## Step 9: Evaluation

> Implement the eval described in ARCHITECTURE.md §19: an `eval` command that runs the crew in
> dry-run mode over a labelled set in evals/cases.json (issue key, expected: fix or skip) and
> writes evals/results/<date>.json with fix rate, first-attempt gate pass rate, skip precision,
> and cost and time per completed task, plus a comparison with the previous result.

Label 15–25 issues from the target repo by hand. Run the eval before the first night and after
every prompt, model or policy change.

## Step 10: Dry run, real run, proof

1. `shift --dry-run` against the target repo for 30 minutes.
2. Pull-the-plug rehearsal: kill the process during a fix, restart, check the log shows
   `shift.resumed` and no duplicate commit or PR.
3. The real night: start `shift`, leave it alone for 6+ hours.
4. Commit `runs/<date>/` (events, Omega trace, morning report).

## Step 11: README and submission

README: what the crew does, architecture diagram, setup, how to run, the pull-the-plug test,
tools used (Tirion as the main build tool; any other AI assistance listed). Then record the demo
(3 minutes or less) and submit.
