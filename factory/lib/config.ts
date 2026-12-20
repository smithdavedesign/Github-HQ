import { readFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import type { ModelTier } from '../../src/lib/agents/model-router'
import type { ScheduledJobName } from './queue'

/**
 * Paths whose changes are hard to undo once people use the product (review by stakes, 2026-12-20, from the
 * AI factory upgrade spec): a factory PR touching one waits for the owner even when every check is green.
 * Case-insensitive regexes over each changed path.
 */
export const DEFAULT_HIGH_STAKES = [
  '(^|/)(migrations?|drizzle)/',
  '(^|/)(db-)?schema\\.(ts|js|sql|prisma)$',
  '\\.sql$',
  '(^|/)(auth|middleware)(/|\\.|-|_)',
  '(^|/)(stripe|checkout|billing|payments?)(/|\\.|-|_)',
  '(^|/)\\.env',
  '(^|/)(secrets?|credentials?)(/|\\.|-|_)',
]

export interface FactoryConfig {
  /** State dir: ledger, workspaces, logs, PAUSE kill-switch. */
  home: string
  /** owner/name allowlist — the factory never touches a repo that isn't listed. */
  repos: string[]
  /** Private repos explicitly allowed to use free cloud models (M1). */
  allowFreeCloud: string[]
  litellm: { url: string; key: string; configPath: string; composeFile: string }
  /** LiteLLM aliases per tier. */
  models: Record<ModelTier, string>
  /** Paid (M2) budget. 0 = paid tier disabled — the default. */
  monthlyBudgetUsd: number
  /** Conservative per-task estimate used to gate M2 before it runs. */
  m2EstimateUsd: number
  /** $/M tokens for computing M2 cost from Claude Code usage (alias names have no price in Claude Code). */
  m2PricePerMTok: { input: number; output: number }
  maxPrsPerCycle: number
  /** Ceiling across all cycles in a local day (the morning target is 3–8 PRs). */
  maxPrsPerDay: number
  /**
   * Repos with this branch get factory PRs targeted at it instead of the default branch
   * Only used when a repo still has this branch; otherwise PRs target the default branch (since
   * 2026-10, RepoHQ and Nexus have none: every change is one PR to main).
   */
  integrationBranch: string
  /**
   * GitHub Copilot (prepaid seat). MC tier = Copilot CLI as a builder; reviews =
   * Copilot code review requested on every factory PR (the independent Reviewer).
   * Both spend premium requests, so each has a daily cap.
   */
  /**
   * `localFallback`: when Copilot doesn't review a factory PR (no premium requests left, review
   * off, daily limit), the local AI stack reviews it with gstack's /review checklist instead
   * (factory/lib/local-review.ts).
   */
  copilot: { enabled: boolean; model: string; maxTasksPerDay: number; review: boolean; maxReviewsPerDay: number; localFallback: boolean }
  /** System events (factory/system): where failure and recovery alerts go. */
  alerts: { slackChannel: string | null }
  /** Tier advisor (lib/tier-advisor.ts): the local model that rates task difficulty 1–3. */
  advisor: { model: string; timeoutMs: number }
  /** Preview smoke test of factory PRs (lib/smoke.ts): public paths per repo (default "/"), and the Vercel team. */
  smoke: { enabled: boolean; paths: Record<string, string[]>; maxPerCycle: number; vercelScope?: string }
  /**
   * Autonomy (the owner's call, 2026-10-12; lib/automerge.ts): `merge` lets the factory merge its own PRs
   * once every check is green and nothing objected; `revert` undoes a merge whose commit turns the base
   * branch red. PRs touching `protectedPaths` (the agents' own rules) stay with the owner, and so do PRs
   * touching `highStakesPatterns` (regexes: schema and migrations, sign-in, secrets, payments; review by
   * stakes, 2026-12-20).
   */
  autonomy: { merge: boolean; revert: boolean; protectedPaths: string[]; highStakesPatterns?: string[] }
  harnessTimeoutMs: number
  /** M0 (local 7B) either finishes fast or not at all. */
  m0TimeoutMs: number
  checkTimeoutMs: number
  /**
   * Where target-repo code (install, checks, the model harness) runs. `docker` (default):
   * a throwaway container per repo with no credentials and allowlisted egress
   * (factory/lib/sandbox.ts). If Docker is down, the cycle is skipped rather than running on
   * the host. `off` runs on the host — only for trusted fixtures (the e2e checks).
   */
  sandbox: SandboxConfig
  /**
   * Promotion ladder (roadmap Phase 75): what each capability may do.
   *   observe → sensed and logged only · report → runs, result goes to the morning report, no PR
   *   pr      → opens draft PRs (for `adversarial-veto`: its FAIL rejects instead of only labelling)
   * New capabilities start at `report`; only the owner promotes them (edit factory.config.json).
   */
  capabilities: Record<Capability, CapabilityStage>
  /** Repos with autonomous PRs unreviewed for 7+ days get no new factory PRs until those are handled (Phase 78). */
  blockOnStaleBotPrs: boolean
  judge: {
    /** Advisory "prove this should NOT merge" pass after the deterministic judge (Phase 77). */
    adversarial: { enabled: boolean; timeoutMs: number; reviewers: Partial<Record<ModelTier, string>> }
    /** Anti-slop lint step inside the judge (factory/lib/anti-slop.ts). On unless set to false. */
    antiSlop?: boolean
  }
  /** Optional RepoHQ sink — mirrors attempts into portfolio_events. */
  repohq: { databaseUrl: string | null; userId: string | null }
  /**
   * When the worker runs scheduled work (cron patterns in the worker's local time zone). The
   * worker turns these into BullMQ job schedulers on start (factory/worker.ts); they replace the
   * launchd calendar install-launchd.sh used to write. A kind left out is not scheduled.
   */
  schedules: Partial<Record<ScheduledJobName, string>>
}

/**
 * Cycles at :05 hourly through the night window (22:00–06:00) plus 12:00, 14:00 and 16:00, the same night and day
 * windows the idea pipeline starts its work in (idea-factory policy.schedule; the owner's call on 2026-10-19: mostly
 * at night, some in the day, none while he's likely at the Mac). The morning report at 06:45; the model scout
 * Sundays 17:10. Until 2026-10-19 cycles also ran at 20:00 and 21:00 and not at 14:00 (Night Shift v2, Phase 80).
 */
export const DEFAULT_SCHEDULES: Record<ScheduledJobName, string> = {
  cycle: '5 0-6,12,14,16,22,23 * * *',
  report: '45 6 * * *',
  scout: '10 17 * * 0',
}

export type CapabilityStage = 'observe' | 'report' | 'pr'

export const CAPABILITIES = [
  'fix-types', 'fix-lint', 'fix-tests', 'lint-autofix', 'deps-audit', 'docs-readme',
  'red-ci', 'security-alerts', 'adversarial-veto', 'owner-requested', 'owner-report', 'tier-advisor',
] as const
export type Capability = typeof CAPABILITIES[number]

export const DEFAULT_CAPABILITIES: Record<Capability, CapabilityStage> = {
  // Proven: verified fixes merged in the first nights.
  'fix-types': 'pr', 'fix-lint': 'pr', 'fix-tests': 'pr', 'lint-autofix': 'pr', 'deps-audit': 'pr', 'docs-readme': 'pr',
  // New (Phases 77–78): earn promotion with evidence first.
  'red-ci': 'report', 'security-alerts': 'report', 'adversarial-veto': 'report',
  // Front door (ai-stack/repohq/CONTRACT.md): starts at `report` like every new capability — it runs
  // the full path (sandbox → judge) and reports "verified, held, no PR" so a clean dry run earns trust
  // first. Promote to `pr` (here or in factory.config.json) to actually open labeled draft PRs.
  'owner-requested': 'report',
  // Agent HQ report requests (Phase 81): read-only investigations that never open a PR, so
  // `report` is their full capability; `observe` turns them off.
  'owner-report': 'report',
  // Tier advisor (lib/tier-advisor.ts): a local model rates each task 1–3. At `report` its advice is
  // logged and scored against outcomes; at `pr` routing starts at the advised tier.
  'tier-advisor': 'report',
}

/** Builder tier → reviewer alias from a different model family (local = Qwen; free-agent = Nemotron → Cohere → Gemini). */
export const DEFAULT_REVIEWERS: Partial<Record<ModelTier, string>> = {
  M0: 'free-agent', M1: 'local-qwen3', MC: 'local-qwen3', M2: 'local-qwen3',
}

export interface SandboxConfig {
  mode: 'docker' | 'off'
  /** Image repositories; the tag is a hash of the Dockerfile, so edits rebuild automatically. */
  workerImage: string
  egressImage: string
  cpus: number
  /** Docker memory limit (swap is capped at the same value). */
  memory: string
  pidsLimit: number
  /** The worker container exits after this long whatever happens (its PID 1 is a timed sleep). */
  lifetimeMs: number
  /** Hostnames the worker may reach through the egress proxy (package registries). */
  allowHosts: string[]
}

export const DEFAULT_SANDBOX: SandboxConfig = {
  mode: 'docker',
  workerImage: 'repohq-factory-worker',
  egressImage: 'repohq-factory-egress',
  cpus: 4,
  memory: '4g',
  pidsLimit: 1024,
  lifetimeMs: 90 * 60_000,
  allowHosts: ['registry.npmjs.org', 'registry.yarnpkg.com'],
}

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')

export function loadConfig(env: NodeJS.ProcessEnv = process.env): FactoryConfig {
  const file = env.FACTORY_CONFIG ?? path.join(ROOT, 'factory.config.json')
  const json = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Partial<FactoryConfig>) : {}
  const home = env.FACTORY_HOME ?? path.join(homedir(), '.repohq-factory')
  const num = (v: string | undefined, d: number) => (v !== undefined && v !== '' && !Number.isNaN(Number(v)) ? Number(v) : d)

  return {
    home,
    repos: json.repos ?? [],
    allowFreeCloud: json.allowFreeCloud ?? [],
    litellm: {
      url: env.FACTORY_LITELLM_URL ?? 'http://localhost:4000',
      // The gateway key lives in LiteLLM's own .env (rotated 2026-10-09; the old constant
      // `sk-local-ai` no longer works). FACTORY_LITELLM_KEY overrides it.
      key: env.FACTORY_LITELLM_KEY ?? readEnvVar(path.join(homedir(), 'ai-stack/litellm/.env'), 'LITELLM_MASTER_KEY') ?? '',
      configPath: env.FACTORY_LITELLM_CONFIG ?? path.join(homedir(), 'ai-stack/litellm/config.yaml'),
      composeFile: env.FACTORY_LITELLM_COMPOSE ?? path.join(homedir(), 'ai-stack/litellm/docker-compose.yml'),
    },
    // MC is a Copilot CLI model name, not a LiteLLM alias. gpt-5-mini is an included
    // (0x premium) model on paid Copilot plans; set copilot.model for a stronger one.
    models: { M0: 'local-agent', M1: 'free-agent', MC: json.copilot?.model ?? 'gpt-5-mini', M2: 'cloud-smart', ...json.models },
    monthlyBudgetUsd: num(env.FACTORY_MONTHLY_BUDGET_USD, json.monthlyBudgetUsd ?? 0),
    m2EstimateUsd: json.m2EstimateUsd ?? 0.5,
    m2PricePerMTok: json.m2PricePerMTok ?? { input: 3, output: 15 },
    maxPrsPerCycle: num(env.FACTORY_MAX_PRS, json.maxPrsPerCycle ?? 1),
    maxPrsPerDay: json.maxPrsPerDay ?? 8,
    integrationBranch: json.integrationBranch ?? 'integration/agent',
    alerts: { slackChannel: json.alerts?.slackChannel ?? null },
    advisor: {
      model: json.advisor?.model ?? 'local-qwen3',
      timeoutMs: json.advisor?.timeoutMs ?? 90_000,
    },
    smoke: {
      enabled: json.smoke?.enabled ?? true,
      paths: json.smoke?.paths ?? {},
      maxPerCycle: json.smoke?.maxPerCycle ?? 3,
      vercelScope: json.smoke?.vercelScope,
    },
    autonomy: {
      merge: json.autonomy?.merge ?? false,
      revert: json.autonomy?.revert ?? true,
      protectedPaths: json.autonomy?.protectedPaths ?? ['factory/', '.github/workflows/', 'src/lib/agents/model-router.ts'],
      highStakesPatterns: json.autonomy?.highStakesPatterns ?? DEFAULT_HIGH_STAKES,
    },
    copilot: {
      enabled: json.copilot?.enabled ?? true,
      model: json.copilot?.model ?? 'gpt-5-mini',
      maxTasksPerDay: json.copilot?.maxTasksPerDay ?? 6,
      review: json.copilot?.review ?? true,
      maxReviewsPerDay: json.copilot?.maxReviewsPerDay ?? 8,
      localFallback: json.copilot?.localFallback ?? true,
    },
    harnessTimeoutMs: json.harnessTimeoutMs ?? 15 * 60_000,
    m0TimeoutMs: json.m0TimeoutMs ?? 4 * 60_000,
    checkTimeoutMs: json.checkTimeoutMs ?? 8 * 60_000,
    sandbox: {
      ...DEFAULT_SANDBOX,
      ...json.sandbox,
      mode: env.FACTORY_SANDBOX === 'off' ? 'off' : json.sandbox?.mode ?? DEFAULT_SANDBOX.mode,
    },
    capabilities: { ...DEFAULT_CAPABILITIES, ...json.capabilities },
    blockOnStaleBotPrs: json.blockOnStaleBotPrs ?? true,
    judge: {
      adversarial: {
        enabled: json.judge?.adversarial?.enabled ?? true,
        timeoutMs: json.judge?.adversarial?.timeoutMs ?? 180_000,
        reviewers: { ...DEFAULT_REVIEWERS, ...json.judge?.adversarial?.reviewers },
      },
      antiSlop: json.judge?.antiSlop ?? true,
    },
    repohq: {
      // Reuse RepoHQ's own .env.local rather than copying the DB secret elsewhere.
      databaseUrl: env.FACTORY_USER_ID ? env.FACTORY_DATABASE_URL ?? readEnvVar(path.join(ROOT, '..', '.env.local'), 'DATABASE_URL') : null,
      userId: env.FACTORY_USER_ID ?? null,
    },
    schedules: json.schedules ?? DEFAULT_SCHEDULES,
  }
}

/** Read one variable from a dotenv file at runtime (value never logged). */
export function readEnvVar(file: string, name: string): string | null {
  if (!existsSync(file)) return null
  const m = new RegExp(`^\\s*${name}\\s*=\\s*["']?([^"'\\n]+?)["']?\\s*$`, 'm').exec(readFileSync(file, 'utf8'))
  return m?.[1] ?? null
}
