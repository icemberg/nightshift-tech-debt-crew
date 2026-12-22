import { BuildNightSummary } from '../application/use-cases/build-night-summary.ts';
import { BuildReport } from '../application/use-cases/build-report.ts';
import { DescribeFix } from '../application/use-cases/describe-fix.ts';
import { DescribePullRequests } from '../application/use-cases/describe-pull-requests.ts';
import { EscalateTask } from '../application/use-cases/escalate-task.ts';
import { FixIssue } from '../application/use-cases/fix-issue.ts';
import { ListCandidates } from '../application/use-cases/list-candidates.ts';
import { PublishReport } from '../application/use-cases/publish-report.ts';
import { QueueTask } from '../application/use-cases/queue-task.ts';
import { ScoutIssues } from '../application/use-cases/scout-issues.ts';
import { VerifyFix } from '../application/use-cases/verify-fix.ts';
import type { Config } from '../config/schema.ts';
import { createPorts, type CrewOptions, type CrewPorts } from './container.ts';
import { crewLines, fixOptions, scoutOptions, verifyOptions } from './options.ts';
import type { Platform } from './platform.ts';

export interface Crew extends Pick<CrewPorts, 'ledger' | 'runLog'> {
  readonly listCandidates: ListCandidates;
  readonly scoutIssues: ScoutIssues;
  readonly queueTask: QueueTask;
  readonly escalateTask: EscalateTask;
  readonly fixIssue: FixIssue;
  readonly describeFix: DescribeFix;
  readonly describePullRequests: DescribePullRequests;
  readonly verifyFix: VerifyFix;
  readonly buildNightSummary: BuildNightSummary;
  readonly buildReport: BuildReport;
  readonly publishReport: PublishReport;
}

/**
 * The use cases for one night, which has its own ledger and its own run log. `night` names their folders:
 * `nightDate`, or another name for a dry run. A dry run never pushes and opens no pull request.
 */
export function createCrew(
  config: Config,
  platform: Platform,
  night: string,
  options: CrewOptions = {},
): Crew {
  const { dryRun = false } = options;
  const ports = createPorts(config, platform, night, options);
  const scouting = scoutOptions(config);
  const { MAX_UNTRUSTED_TEXT_CHARS: maxUntrustedTextChars } = config;
  const fixing = fixOptions(config);
  const verifying = verifyOptions(config, platform.sonarUrl, dryRun);
  return Object.freeze({
    ledger: ports.ledger,
    runLog: ports.runLog,
    listCandidates: new ListCandidates(ports, scouting),
    scoutIssues: new ScoutIssues(ports, scouting),
    queueTask: new QueueTask(ports, { ...scouting, maxUntrustedTextChars }),
    escalateTask: new EscalateTask(ports, { maxUntrustedTextChars }),
    fixIssue: new FixIssue(ports, fixing),
    describeFix: new DescribeFix(ports),
    verifyFix: new VerifyFix(ports, verifying),
    describePullRequests: new DescribePullRequests(ports, { ...fixing, ...verifying }),
    ...reporting(config, ports),
  });
}

function reporting(
  config: Config,
  ports: CrewPorts,
): Pick<Crew, 'buildNightSummary' | 'buildReport' | 'publishReport'> {
  const { noGaming } = fixOptions(config);
  const buildNightSummary = new BuildNightSummary(ports);
  const options = { crew: crewLines(config), noGaming };
  const buildReport = new BuildReport(ports, buildNightSummary, options);
  return { buildNightSummary, buildReport, publishReport: new PublishReport(ports, buildReport) };
}
