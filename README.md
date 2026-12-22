# Night Shift: Tech Debt Crew

A team of AI agents that pays down tech debt overnight, built for the
[WeMakeDevs Night Shift hackathon](https://www.wemakedevs.org/hackathons/nightshift).

Each night the crew picks safe SonarQube issues in a target Java repo, fixes them
one at a time, and only marks a change ready once SonarQube passes it. In the
morning you get a short report of what was fixed and what needs you.

## The crew

| Agent | Job |
|---|---|
| **Scout** | Reads open issues from SonarQube Cloud and queues the safe ones |
| **Fixer** | Hands each issue to Tirion, which writes the fix on its own branch |
| **Verifier** | Runs the tests, opens a pull request and waits for the SonarQube quality gate |
| **Reporter** | Writes the morning report: what was fixed, what failed, what needs you |

## Built with

- [Tirion](https://www.tirioncode.com/), Sonar's coding agent, to write this project
  and to make every code change the crew proposes
- [Omega](https://github.com/future-agi/omega), Future AGI's agent framework, to run
  the crew and resume after a crash from the last saved step
- [SonarQube Cloud](https://www.sonarsource.com/products/sonarqube/cloud/) to check
  both this repo and every fix

## Status

Work in progress: the crew runs a whole night, tested against scripted models and fake tools. It has not yet
run a real night. The HTML report, Discord and the evaluation are still to come.

- [Architecture](docs/ARCHITECTURE.md): layers, agents, crash recovery
- [Test strategy](docs/TESTING.md): unit to chaos and red-team testing, coverage and CI gates
- [Build plan](docs/BUILD_PLAN.md): the steps Tirion builds, in order
- [AGENTS.md](AGENTS.md): coding rules every coding agent follows

## Set up

You need Node.js 22.18+, git, the GitHub CLI (`gh auth login`) and Tirion, all on your `PATH`, a running
Docker, and a target repository (Java with Maven) that SonarQube Cloud has analysed.

1. `npm ci`
2. Copy `.env.example` to `.env` and fill it in. Every setting is explained there. The agents need an API
   key for each model vendor they use, in `.env` or in your system's environment (which wins), and a price
   for each model in `MODEL_PRICES`. Models of [aicredits.in](https://aicredits.in), paid in rupees, are named
   like `aicredits:anthropic/claude-haiku-5.5`.
3. Fetch what the tests need offline, check everything, then look at what the crew would pick:

```
npm start -- prefetch
npm start -- doctor
npm start -- scout --dry-run
```

4. Try a night that pushes nothing, then run the real one. Leave the terminal open:

```
npm start -- shift --dry-run
npm start -- shift
npm start -- report
```

| Command | What it does | Exit code |
|---|---|---|
| `doctor` | one line per check: tools, settings, model API keys (present or missing), target repository, SonarQube, folders, and the aicredits balance when a model uses it | 1 if a check fails |
| `prefetch` | downloads the pinned Docker image if it is missing, and fills `MAVEN_REPO_LOCAL` with a test run of the default branch. Run it again when the target's dependencies change | 1 on an error |
| `scout --dry-run` | lists the issues the crew would queue, and changes nothing | 1 on an error |
| `shift` | fixes issues until `SHIFT_END_TIME`, opens a pull request for each verified fix, then writes the report | 1 on an error, when Docker or its image is not ready, or when too many steps failed in a row; 0 when it stops early for `MAX_RUN_USD`, an empty aicredits wallet or a rate limit |
| `shift --dry-run` | the same work, **paid model and Tirion runs included**, but pushes nothing and opens no pull request | as `shift` |
| `report [YYYY-MM-DD]` | the numbers of this night, or of the night that began on that date | 1 if nothing was recorded |
| `describe-prs --night <date> [--apply]` | shows what the pull requests of that night would say with the text the crew writes today, and which ones it would label for a person. Only `--apply` writes it | 1 if the night opened none, or on an error |

The dry run also asks GitHub, through git and `gh`, which issues an earlier night already published, and
leaves those out. To let the crew try one again, close its pull request and delete its
`nightshift/<issue key>` branch.

If a shift is stopped, by Ctrl+C, a crash or a power cut, start the same command again: it goes on where it
stopped, after up to a minute. The log, the Omega trace and `morning-report.md` of each night are in
`runs/<date>/`. `MAX_RUN_USD` caps what you pay; runs of Tirion that your subscription covers do not count.

When the aicredits wallet runs empty, the shift writes its report and stops. Top up and start it again before
`SHIFT_END_TIME`: it goes on with the task it had to leave. A refused key stops the shift at once, without a
report; `npm start -- report` still shows the numbers.

The target's tests run code the model changed, so they run in a throwaway Docker container without network
or access to your files. Docker must stay running all night. `TEST_SANDBOX=local` runs them directly on your
machine instead, with your rights and with the Maven on your `PATH`; `doctor` and `shift` then warn you. The
container has no display, so tests that need one may be skipped there: list the code they cover in
`EXCLUDED_PATHS`.

## Tools used

- **Tirion** is the main tool used to build this project.
- **Claude** (Anthropic) helped plan the architecture and write the design documents.

## License

[MIT](LICENSE)
