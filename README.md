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

Work in progress: the checks, the dry run and the report below work; the night shift itself is
being built.

- [Architecture](docs/ARCHITECTURE.md): layers, agents, crash recovery
- [Test strategy](docs/TESTING.md): unit to chaos and red-team testing, coverage and CI gates
- [Build plan](docs/BUILD_PLAN.md): the steps Tirion builds, in order
- [AGENTS.md](AGENTS.md): coding rules every coding agent follows

## Set up

You need Node.js 22.18+, git, Maven with a JDK, the GitHub CLI (`gh auth login`) and Tirion, all on
your `PATH`, and a target repository that SonarQube Cloud has analysed.

1. `npm ci`
2. Copy `.env.example` to `.env` and fill it in. Every setting is explained there. The agents need an API
   key for each model vendor they use, in `.env` or in your system's environment (which wins), and a price
   for each model in `MODEL_PRICES`.
3. Check everything, then look at what the crew would pick:

```
npm start -- doctor
npm start -- scout --dry-run
npm start -- report
```

| Command | What it does | Exit code |
|---|---|---|
| `doctor` | one line per check: tools, settings, model API keys (present or missing), target repository, SonarQube, folders | 1 if a check fails |
| `scout --dry-run` | lists the issues the crew would queue, and changes nothing | 1 on an error |
| `report [YYYY-MM-DD]` | the numbers of this night, or of the night that began on that date | 1 if nothing was recorded |

The dry run also asks GitHub, through git and `gh`, which issues an earlier night already published, and
leaves those out. To let the crew try one again, close its pull request and delete its
`nightshift/<issue key>` branch.

Until the test sandbox is built (BUILD_PLAN.md Step 4b), the target's tests run directly on your
machine, with your rights.

## Tools used

- **Tirion** is the main tool used to build this project.
- **Claude** (Anthropic) helped plan the architecture and write the design documents.

## License

[MIT](LICENSE)
