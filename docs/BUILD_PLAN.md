# Build plan

Tirion builds the project one step at a time. For each step: open Tirion in the repo folder,
paste the prompt into `/plan`, review the plan, accept it with Build, run `npm run check`,
then `/review`, then commit. `AGENTS.md` and `docs/TESTING.md` apply to every step: **every step
ships with its tests**, and a step is not done until its tests and SonarQube pass.

---

## Step 0: Project skeleton, tooling and CI

**Goal:** an empty project with every quality gate already switched on.

> Set up this repo as a TypeScript Node.js project following AGENTS.md, docs/ARCHITECTURE.md §4
> and docs/TESTING.md. Create package.json (type module, engines node >= 22.18), tsconfig.json with
> the strict options in AGENTS.md, ESLint flat config (typescript-eslint strict-type-checked,
> eslint-plugin-security, and no-restricted-imports overrides enforcing the layer rules for
> src/domain, src/application, src/infrastructure and src/agents), Prettier, and Vitest with v8
> coverage and per-folder thresholds from TESTING.md §3. Use Vitest projects so these scripts run
> separately: test:unit, test:integration, test:contract, test:agents, test:security, test:e2e,
> test:chaos, plus lint, typecheck, format:check, and check (all of them except e2e and chaos,
> with coverage). Create the folder layout from ARCHITECTURE.md §4 and the tests/ layout from
> TESTING.md §4. Add .gitattributes forcing LF. Add a GitHub Actions workflow with the static,
> test and security stages from TESTING.md §6 on ubuntu-latest and windows-latest, including
> gitleaks and npm audit --audit-level=high, plus a Dependabot config for npm and actions. Add
> src/config/schema.ts (zod schema for ARCHITECTURE.md §11) with loadConfig that fails fast and
> never prints secret values, plus its tests. Add .env.example documenting every variable.

**Done when:** `npm run check` passes locally and in CI on both OSes; a deliberate wrong import
(domain → infrastructure) fails lint; the gitleaks job runs green on `main`.

## Step 1: Domain model and policies

> Implement the domain layer from ARCHITECTURE.md §5 and the error hierarchy from §20: SonarIssue,
> FixTask, Attempt, TaskStatus, NightSummary, TaskStateMachine (§5.2), the IssueSpecification
> pattern with and/or/not and the concrete specs, FixLimits, and the untrusted-text truncation
> helper. Pure TypeScript, no I/O. Tests: unit tests for every rule and every illegal transition,
> fast-check property tests from TESTING.md §5.2, and guardrail tests for FixLimits from §5.3.

## Step 1b: No-gaming policy

> Add NoGamingPolicy to src/domain/policies as described in ARCHITECTURE.md §5.3, and extend
> DiffStats so each changed file can carry its added and removed lines and its kind (regular,
> symlink, submodule). Add sonar-project.properties and .sonarcloud.properties to FixLimits'
> forbidden files. NoGamingPolicy.check returns every violation; assertWithin throws a DomainError
> subclass (FixGamingError, code FIX_GAMING). Pure domain code. Tests: unit tests, the guardrail
> cases in TESTING.md §5.3, and a fast-check property that adding any suppression marker to any
> added line is always rejected.

## Step 2: Ports and the test harness

> Add the port interfaces from ARCHITECTURE.md §6, each with a doc comment stating its errors,
> idempotency and timeouts. Build the test infrastructure from TESTING.md §4: in-memory fakes for
> every port, shared port contract suites (for example workspaceContract(factory)) run against
> each fake, fake-tirion/fake-gh/fake-mvn scripts driven by scenario files that record their calls,
> StubSonarServer, ScriptedModelServer (OpenAI-compatible, scripted tool calls), TempGitRepo with a
> local bare origin, CanarySecrets, fixtures/sample-java, and the injection corpus structure from
> TESTING.md §5.8. Test the harness pieces that hold logic.

## Step 3: Use cases

> Implement the use cases from ARCHITECTURE.md §7, each a class with one execute method,
> constructor-injected ports, and idempotent behaviour. Tests from TESTING.md §5.1–5.3: every path
> with the fakes, a property test that running each use case twice equals running it once, and
> guardrail tests for retry caps, budget and task caps.

## Step 4: Infrastructure adapters

One adapter per commit, in this order. Each commit adds integration tests (TESTING.md §5.4) and
runs the port's contract suite against the real adapter (§5.5).

1. `ProcessRunner` (execFile, args array, cwd, timeout with kill, allow-listed env) and
   `HttpClient` + `RetryingHttpClient`. On Windows, Maven is `mvn.cmd` (and some tools install
   as `.cmd` launchers), which `execFile` cannot start without a shell: resolve and run such
   launchers safely, still with an argument array.
2. `FileTaskLedger` (atomic write) and `JsonlRunLog` (secret redaction).
3. `SonarCloudIssueSource` and `SonarCloudQualityGate`, with recorded-response schema contracts.
   `project_status` does not say which commit it analysed: take the verdict and the commit from
   the pull request's analysis (`api/project_pull_requests/list` returns both in one response), and
   report PENDING when there is none for that exact SHA (`gateResultForCommit`). Record the real
   responses into `tests/support/fixtures/sonar/` here.
4. `GitCliWorkspace` (refuses the default branch in every spelling) and `GhCliPullRequestHost`.
5. `MavenTestRunner`.
6. `TirionCliCodeFixer` (ARCHITECTURE.md §8.1), with a recorded result-json contract. Its model comes
   from `FIXER_TIRION_MODEL` and `FIXER_TIRION_PROFILE` (passed as `TIRION_BUILD_PROVIDER_PROFILE`).

> Implement adapter N from docs/BUILD_PLAN.md Step 4 following ARCHITECTURE.md, AGENTS.md and
> TESTING.md. Use ProcessRunner/HttpClient only. Add integration tests for argument building,
> parsing, each error and exit-code path and timeouts, run the port contract suite against it, and
> add red-team cases for any outside text this adapter passes on.

## Step 4b: Sandboxed test runner

The target's tests run code the model changed. Run locally, that code could read anything the
user's account can read (including stored `gh` and Tirion sign-ins).

> Add DockerMavenTestRunner, a second TestRunner adapter (Strategy pattern) selected by
> TEST_SANDBOX=docker|local (default docker). It runs `mvn -o --batch-mode test` in a throwaway
> container: `--network none`, `--read-only` root with a tmpfs for /tmp, the repo bind-mounted,
> a dedicated Maven repository volume, `--cap-drop ALL`, `--security-opt no-new-privileges`,
> CPU/memory/pids limits, non-root user, and a pinned image digest. A `prefetch` step (run by
> `doctor`/before the shift, with network) fills the Maven volume via
> `mvn dependency:go-offline`. Tests: argument building, every flag above present, offline
> failure surfaces as FAILED with a clear message, and a security test that the container
> cannot reach the network or the host home folder. Keep MavenTestRunner as the `local`
> strategy, with a loud warning at start-up when it is chosen.

**Built differently than first planned** (ARCHITECTURE.md §14), after measuring it on JFreeChart:
- No Maven volume: Maven works offline with `MAVEN_REPO_LOCAL` mounted read-only.
- `npm start -- prefetch` runs the tests of a fresh clone with network. `dependency:go-offline` is not enough:
  it misses the JUnit provider that surefire picks while it runs. `doctor` and `shift` only check.
- `target/` is in memory, which took 99 s instead of 260 s on Docker Desktop, and `.git` is read-only.

## Step 5: Composition root and CLI

> Implement src/bootstrap/container.ts and src/bootstrap/main.ts with `doctor`,
> `scout --dry-run` and `report`. Tests: doctor reports each missing binary, token and config
> value with exit code 1; config errors never show secrets.

`scout` without `--dry-run` is refused: only `shift` (Step 6) queues tasks. `report` prints the night's
numbers as text; `shift` writes them as Markdown, and Step 7 adds the HTML file and Discord.

**Done when:** `doctor` passes on this machine and `scout --dry-run` lists safe candidates from
the target project without changing anything.

## Step 6: Omega agents and crew

Study Omega cookbook recipes 39, 41, 45, 46 and 52 first.

> Implement src/agents following ARCHITECTURE.md §8 and Part B (§16–18 and the circuit breaker in
> §20): Omega tools wrapping the use cases with strict zod schemas, versioned prompts in
> src/agents/prompts with untrusted text in labelled, truncated blocks, the Scout, Fixer,
> Verifier and Reporter agents, the per-issue durable run (Fixer → Verifier, one handoff back),
> and shift.ts. Use SqliteDurableRunStore under STATE_DIR, recoverStaleAfterMs, spendBudget and
> OMEGA_TRACE_FILE. Add the `shift` command. Tests: agent tests with ScriptedModelServer
> (TESTING.md §5.6) and the full red-team suite with a malicious scripted model (§5.8).

**Built differently than first planned** (ARCHITECTURE.md §8 and §9): one durable run per step, linked by
code, because a durable run ends at a handoff; and a small Markdown report, so that `shift` has something to
publish.

## Step 7: Morning report

> `shift` already publishes a Markdown report (MarkdownReportPublisher, Step 6). Add the HTML report in
> RUNS_DIR/<night>/ and the optional Discord webhook via ReportPublisher. Numbers come only from NightSummary. Tests: snapshot tests, HTML escaping of
> hostile issue text, Discord length limits, and "report numbers ignore what the model claims".

## Step 7b: A morning report worth waking up to

What a person reads first in the morning: short, honest, and the same model in every place. Five commits, each with its
tests first and a green `npm run check`.

1. **HTML dashboard**, `morning-report.html`: what needs you, the night in numbers, what went wrong, a timeline, what is
   ready, the Reporter's words. One file, no scripts, light and dark, readable on a phone, in local time.
2. **Discord**, optional: one short message per night that can ping nobody. A failure never ends the night.
3. **One publisher for all of them**, in the order Markdown, HTML, Discord.
4. **Earlier nights:** `report <date> --html` builds the page again, and `report <date> --discord` sends that night's
   message once.
5. **README:** a picture of the first night's page.

## Step 8: End-to-end and chaos

> Implement the hermetic E2E suite (TESTING.md §5.7) and the automated pull-the-plug chaos suite
> (§5.10) that kills the shift process at every event boundary on both Linux and Windows and
> checks the final state equals an uninterrupted run. Add both to CI.

## Step 8b: A crew that heals itself, explains itself, and a README to match

Why: on the night of 2026-12-21 the network dropped for a few seconds, the three quick tries were used up and a
Scout round was lost for 30 minutes. A review also showed that a fix could change an expected value and pass.

Eight commits, in this order, one after another. Each has its tests, written first, and a green `npm run check`.

1. **H, loopholes in the checks of a fix.** Tests run on a clean checkout of the exact commit; new ignored files and
   changed git settings are found and undone; `NoGamingPolicy` refuses weakened tests; the surefire counts are
   compared with the base commit; a fix must be near its issue.
2. **D, pull requests that explain the fix.** The Fixer describes the fix through a tool, and code builds the title and
   body from inert text. A human hand-over gets a comment and the label `needs-human`.
   `describe-prs --night <date>` shows what it would change on that night's pull requests, and writes only with
   `--apply`.
3. **A, wait out an outage.** When a service is down, the shift waits and takes the same task again, without using an
   attempt or counting for the breaker. One retry layer for failures. A rate limit (HTTP 429 or `Retry-After`, from
   SonarQube, GitHub or gh) is no failure: wait as long as asked, then go on. The gate deadline leaves waits out.
4. **B, one shift at a time, and resume after a crash.** A lock with a token on a pipe or socket; `resume` goes on only
   after a crash; `stop` asks the running shift to stop exactly as Ctrl+C does; `autostart install | remove | status`
   registers a scheduled task that shows no window (`conhost.exe --headless`), with no stored password and no
   administrator rights. The note of git's settings (H) must survive a crash too.
5. **E, one answer per problem.** The Fixer and the Verifier see how earlier issues of the same rule ended tonight. A
   claim that SonarQube is wrong is marked as unverified.
6. **F, a morning report a person can act on.** Times, waits and spend from code; hand-overs grouped by rule; no numbers
   or file names from the Reporter. A Tirion run of unknown cost is charged `TIRION_MAX_MODEL_REQUESTS` times
   `TIRION_MAX_USD_PER_REQUEST` (default 0.005), as covered when tonight's last priced Tirion run was fully covered,
   else as billable. The same evidence decides whether a run gets a cost cap.
7. **C, learn from the results.** A rule that keeps failing is left out for the rest of the night. An issue handed to a
   human stays out until SonarQube updates it. SonarQube is asked only for `ALLOWED_RULES`.
8. **G, README.** It stands alone as an open-source project and describes only what the code does: a short, striking top,
   six Mermaid diagrams, a card for each agent, the results of the first night with what it missed, and folded detail.
   Tests check its links, configuration table, state diagram, tools, commands and results.

## Step 9: SonarQube CI analysis and nightly jobs

> Add the sonar stage (SonarQube Cloud scan with lcov coverage) and sonar-project.properties, and
> a scheduled nightly workflow for Stryker mutation testing on src/domain and src/application,
> the long-run test (§5.11) and the live red-team run.

Then in SonarQube Cloud: Administration → Analysis Method → turn off Automatic Analysis, and add
`SONAR_TOKEN` as a GitHub Actions secret.

## Step 10: Security audit and evaluation

1. Write `docs/SECURITY_AUDIT.md` (TESTING.md §5.8.1) and fix every finding.
2. > Implement the `eval` command (ARCHITECTURE.md §19): dry-run the crew over evals/cases.json
   > and write evals/results/<date>.json with fix rate, first-attempt gate pass rate, skip
   > precision, injection-follow rate from the live red-team run, and cost and time per completed
   > task, compared with the previous result.
3. Label 15–25 real issues from the target repo by hand.

## Step 11: Dry run, real run, proof

1. Pre-flight checklist (TESTING.md §7).
2. 30-minute `shift --dry-run` against the target repo.
3. Manual pull-the-plug rehearsal for the demo.
4. The real night: start `shift`, leave it alone for 6+ hours.
5. Commit `runs/<date>/` (events, Omega trace, morning report).

## Step 12: README and submission

README: what the crew does, architecture diagram, setup, how to run, test strategy summary, the
pull-the-plug test, security model, tools used (Tirion as the main build tool; any other AI
assistance listed). Record the demo (3 minutes or less) and submit.
