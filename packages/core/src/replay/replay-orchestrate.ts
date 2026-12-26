import { canonicalJson } from './canonical-json.js';
import { ReplayControllerClock } from './controller-clock.js';
import { recordedActionReadAuthority } from '../engine/action-verification-authority.js';
import { authorizeRecordedVerification } from '../engine/verification-allowance.js';
import { createTokenFactoryClient } from '../llm/token-factory.js';
import { OpenAiClient } from '../llm/openai.js';
import { TypeSafeClient } from '../llm/typesafe.js';
import { TavilyClient } from '../diagnose/tavily.js';
import type { CaseFile } from '../domain.js';
import type { Executor } from '../executor/types.js';
import { GitHubAdapter } from '../github/adapter.js';
import type { TextArtifactPort } from '../github/types.js';
import { orchestrate } from '../orchestrate.js';
import { LEGACY_TRIAGE_POLICY } from '../engine/triage.js';
import type { RuntimeId } from '../runtime/types.js';
import type { RecordedHttpBoundary, RecordedHttpExchange, ReplayBundle } from './bundle.js';
import { describeMethodCall, RecordedCallCursor, rethrowEarliestMismatch } from './recorded-call-cursor.js';
import { EXECUTOR_CURSOR_OPTIONS, RecordedExecutor, type RecordedExecutorOrdering } from './replay-executor.js';
import { replayFetch } from './replay-fetch.js';
import {
  describePortCall,
  replayingGitHubApi,
  type RecordedGitHubMutation,
  type RecordedPortCall,
} from './replay-github.js';
import { RecordedRepository } from './replay-repository.js';
import { parseReplayBundle, ReplayValidationError } from './validate.js';

export interface ReplayBundleOptions {
  executor?: Executor;
  /** Timing of the recorded executor's in-order release; the defaults suit real replays. */
  executorOrdering?: RecordedExecutorOrdering;
  artifact?: TextArtifactPort;
  runtimeId?: RuntimeId;
}

export interface ReplayBundleResult {
  caseFile: CaseFile;
  mutations: RecordedGitHubMutation[];
}

interface ReplayCursor {
  readonly firstMismatchOrder: number;
  assertConsumed(): void;
  rethrowMismatch(): void;
}

function recordedCaseFileUrl(bundle: ReplayBundle): string | undefined {
  for (const call of bundle.github) {
    for (const arg of call.args) {
      if (typeof arg !== 'object' || arg === null) continue;
      const detailsUrl = (arg as { detailsUrl?: unknown }).detailsUrl;
      if (typeof detailsUrl === 'string' && detailsUrl.length > 0) return detailsUrl;
    }
  }
  return undefined;
}

class ReplayTextArtifactPort implements TextArtifactPort {
  private readonly caseFileUrl: string | undefined;

  constructor(bundle: ReplayBundle) {
    this.caseFileUrl = recordedCaseFileUrl(bundle);
  }

  uploadTextArtifact(
    name: string,
    _content: string,
    extension: 'html' | 'json',
  ): Promise<{ url: string }> {
    if (extension === 'html' && this.caseFileUrl) {
      return Promise.resolve({ url: this.caseFileUrl });
    }
    return Promise.resolve({ url: `replay://artifact/${encodeURIComponent(name)}` });
  }
}

export async function replayBundle(
  bundle: ReplayBundle,
  options: ReplayBundleOptions = {},
): Promise<ReplayBundleResult> {
  const validated = parseReplayBundle(bundle);
  if (!validated.completeness.complete) {
    throw new ReplayValidationError(
      'bundle',
      'is partial; complete provider, repository, and sandbox recordings are required',
    );
  }
  const [owner, repo] = validated.repo.split('/');
  if (!owner || !repo) throw new ReplayValidationError('bundle.repo', 'must use owner/repo format');
  const portCursor = new RecordedCallCursor<RecordedPortCall>(
    [...validated.github, ...validated.repository],
    describePortCall,
    'port',
  );
  const httpCursor = new RecordedCallCursor<RecordedHttpExchange>(
    validated.http.filter(({ boundary }) => boundary !== 'contree'),
    (exchange) => ({ method: exchange.boundary, args: [] }),
    'HTTP',
  );
  const executorCursor = options.executor === undefined
    ? new RecordedCallCursor(validated.executor, describeMethodCall, 'executor', EXECUTOR_CURSOR_OPTIONS)
    : undefined;
  const githubReplay = replayingGitHubApi(validated, portCursor);
  const repository = new RecordedRepository(
    validated.repository,
    portCursor,
    validated.runtimeDetection?.evidencePaths,
  );
  const recordedExecutor = options.executor === undefined
    ? new RecordedExecutor(validated.executor, (args) => repository.normalizeArgs(args), executorCursor, options.executorOrdering)
    : undefined;
  const executor = options.executor ?? recordedExecutor!;
  const long = validated.configuration.longVerification;
  const clock = validated.configuration.controllerClock ? new ReplayControllerClock(validated.configuration.controllerClock) : undefined;
  if (long && !recordedExecutor) throw new ReplayValidationError('bundle.configuration.longVerification', 'recorded approval cannot authorize a custom/live executor');
  const readAuthority = long ? recordedActionReadAuthority({ packet: long.packet, provenance: long.provenance, executor: recordedExecutor }) : undefined;
  const github = new GitHubAdapter(githubReplay.api, {
    owner,
    repo,
    runId: validated.runId,
    ...(readAuthority === undefined ? {} : { explicitAuthority: readAuthority }),
    artifact: options.artifact ?? new ReplayTextArtifactPort(validated),
  });
  const llm = createTokenFactoryClient({
    apiKey: 'replay-only',
    models: validated.configuration.models,
    routingProfileId: validated.configuration.routingProfileId,
    recordedReplay: true,
  }, { fetch: replayFetch(validated, 'nebius', httpCursor) });
  const tavily = new TavilyClient('replay-only', {
    fetch: replayFetch(validated, 'tavily', httpCursor),
  });
  const hasBoundary = (boundary: RecordedHttpBoundary): boolean =>
    validated.http.some((exchange) => exchange.boundary === boundary);
  const secondOpinion = hasBoundary('openai')
    ? new OpenAiClient(
        { apiKey: 'replay-only', ledger: llm.ledger },
        { fetch: replayFetch(validated, 'openai', httpCursor) },
      )
    : undefined;
  const typesafeAudit = hasBoundary('typesafe')
    ? new TypeSafeClient(
        { apiKey: 'replay-only', ledger: llm.ledger },
        { fetch: replayFetch(validated, 'typesafe', httpCursor) },
      )
    : undefined;
  const semantic = validated.configuration.semantic === undefined ? undefined : {
    config: validated.configuration.semantic,
    // Replay observes the recorded local capture boundary without writing new files.
    capture: async () => {},
    client: new TypeSafeClient(
      { apiKey: 'replay-only', ledger: llm.ledger, model: validated.configuration.semantic.model },
      { fetch: replayFetch(validated, 'typesafe', httpCursor) },
    ),
  };
  const runtimeId = options.runtimeId ??
    validated.runtimeDetection?.runtime ??
    validated.configuration.runtimeId;
  const cursors: ReplayCursor[] = [portCursor, httpCursor];
  if (executorCursor) cursors.push(executorCursor);
  try {
    try {
      const caseFile = await orchestrate({
        runId: validated.runId,
        evidenceMode: 'replay',
        legacyAuditPresentation: validated.configuration.auditPresentation === undefined,
        auditPresentation: validated.configuration.auditPresentation,
        ...(clock ? { controllerStartedAt: clock.startedAt, clockNow: domain => clock.now(domain) } : {}),
        ...(validated.configuration.operationDeadlines === undefined && recordedExecutor ? { legacyRecordedExecution: true } : {}),
        ...(readAuthority === undefined ? {} : { explicitAuthority: readAuthority }),
        ...(long?.controllerWallTimeSec === undefined ? {} : { recordedControllerWallTimeSec: long.controllerWallTimeSec }),
        ...(long === undefined ? {} : { authorizeVerification: async plan => {
          if (!long.admitted) throw new Error('Recorded long-verification allowance was not admitted');
          return authorizeRecordedVerification({ packet: long.packet, plan, executor: recordedExecutor, ...(clock ? { now: () => clock.now('verification') } : {}) });
        } }),
        ...(long ? { onFinalVerification: frame => { if (!long.finalPhase || canonicalJson(frame) !== canonicalJson(long.finalPhase)) throw new ReplayValidationError('bundle.configuration.longVerification.finalPhase', 'consumed candidate or shared budget differs'); } } : {}),
        github,
        repository,
        executor,
        llm,
        ...(secondOpinion === undefined ? {} : { secondOpinion }),
        ...(typesafeAudit === undefined ? {} : { typesafeAudit }),
        ...(semantic === undefined ? {} : { semantic }),
        cost: llm.ledger,
        triageN: validated.configuration.triageN,
        raceK: validated.configuration.raceK,
        ...(validated.configuration.repairBudgets === undefined
          ? {}
          : { repairBudgets: validated.configuration.repairBudgets }),
        ...(validated.configuration.search === undefined
          ? {}
          : { search: validated.configuration.search }),
        tavily,
        ...(validated.configuration.imageRef === undefined
          ? {}
          : { imageRef: validated.configuration.imageRef }),
        ...(runtimeId === undefined
          ? {}
          : { runtimeId }),
        ...(validated.configuration.sourceReferenceOrder === undefined
          ? {}
          : { sourceReferenceOrder: validated.configuration.sourceReferenceOrder }),
        repairVerificationScope:
          validated.configuration.repairVerificationScope ?? 'full',
        triagePolicy: validated.configuration.triagePolicy ?? LEGACY_TRIAGE_POLICY,
      });
      if (validated.configuration.semanticBudget !== undefined && canonicalJson(caseFile.semanticDecisions?.budget) !== canonicalJson(validated.configuration.semanticBudget)) throw new ReplayValidationError('bundle.configuration.semanticBudget', 'replayed semantic consumption differs from the recorded final counters');
      rethrowEarliestMismatch(cursors);
      for (const cursor of cursors) cursor.assertConsumed();
      clock?.assertConsumed();
      return { caseFile, mutations: githubReplay.mutations };
    } catch (error) {
      rethrowEarliestMismatch(cursors);
      throw error;
    }
  } finally {
    recordedExecutor?.dispose();
    await repository.cleanup();
  }
}
