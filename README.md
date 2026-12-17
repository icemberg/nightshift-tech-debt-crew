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

Work in progress. Setup steps, configuration (`.env.example`) and run logs
(`runs/`) will be added as the crew is built.

- [Architecture](docs/ARCHITECTURE.md): layers, agents, crash recovery
- [Test strategy](docs/TESTING.md): unit to chaos and red-team testing, coverage and CI gates
- [Build plan](docs/BUILD_PLAN.md): the steps Tirion builds, in order
- [AGENTS.md](AGENTS.md): coding rules every coding agent follows

## Tools used

- **Tirion** is the main tool used to build this project.
- **Claude** (Anthropic) helped plan the architecture and write the design documents.

## License

[MIT](LICENSE)
