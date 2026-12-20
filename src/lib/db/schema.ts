import {
  pgTable,
  text,
  integer,
  boolean,
  timestamp,
  date,
  serial,
  real,
  numeric,
  jsonb,
  index,
  uniqueIndex,
  primaryKey,
} from 'drizzle-orm/pg-core'
import { relations } from 'drizzle-orm'

// ─── Auth.js required tables ─────────────────────────────────────────────────

export const accounts = pgTable(
  'accounts',
  {
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    provider: text('provider').notNull(),
    providerAccountId: text('provider_account_id').notNull(),
    refresh_token: text('refresh_token'),
    access_token: text('access_token'),
    expires_at: integer('expires_at'),
    token_type: text('token_type'),
    scope: text('scope'),
    id_token: text('id_token'),
    session_state: text('session_state'),
  },
  (account) => [
    primaryKey({ columns: [account.provider, account.providerAccountId] }),
  ],
)

export const sessions = pgTable('sessions', {
  sessionToken: text('session_token').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  expires: timestamp('expires', { mode: 'date' }).notNull(),
})

export const verificationTokens = pgTable(
  'verification_tokens',
  {
    identifier: text('identifier').notNull(),
    token: text('token').notNull(),
    expires: timestamp('expires', { mode: 'date' }).notNull(),
  },
  (vt) => [primaryKey({ columns: [vt.identifier, vt.token] })],
)

// ─── Users ───────────────────────────────────────────────────────────────────

export const users = pgTable('users', {
  id: text('id').primaryKey(),
  name: text('name'),
  email: text('email').unique(),
  emailVerified: timestamp('email_verified', { mode: 'date' }),
  image: text('image'),
  githubId: integer('github_id').unique(),
  githubLogin: text('github_login'),
  githubToken: text('github_token'), // AES-256-GCM encrypted via crypto-utils.ts (enc: prefix), set in auth.ts events.signIn
  lastSyncedAt: timestamp('last_synced_at', { mode: 'date' }),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  // Phase 7: public portfolio
  publicProfile: boolean('public_profile').default(false),
  // Phase 25: hours available per week for time allocation
  hoursPerWeek: integer('hours_per_week').default(10),
  // Phase 37: Stripe integration
  stripeApiKey: text('stripe_api_key'),
  // Subscription fields written by the Stripe webhook handler
  stripeCustomerId:         text('stripe_customer_id'),
  stripeSubscriptionId:     text('stripe_subscription_id'),
  stripePlan:               text('stripe_plan').default('free'),        // 'free' | 'pro' | 'team'
  stripeSubscriptionStatus: text('stripe_subscription_status'),         // 'active' | 'canceled' | 'past_due' …
  // Phase 44: Bring Your Own LLM Key
  llmProvider: text('llm_provider').default('anthropic'), // anthropic | openai | gemini
  llmApiKey: text('llm_api_key'),   // legacy single-key field (kept for migration safety)
  llmKeys: jsonb('llm_keys').$type<Partial<Record<string, string>>>(), // { anthropic?, openai?, gemini? }
  // Phase 49: Push notifications
  notificationWebhookUrl: text('notification_webhook_url'),
  healthAlertThreshold: integer('health_alert_threshold').default(55),
  // Phase 53: Auto-dispatch (agentic workforce)
  autoDispatchEnabled:           boolean('auto_dispatch_enabled').default(false),
  // G7: Scheduled skill runs
  autoRunHealthWeekly:   boolean('auto_run_health_weekly').default(false),
  autoRunRetroWeekly:    boolean('auto_run_retro_weekly').default(false),
  autoRunCanaryOnDeploy: boolean('auto_run_canary_on_deploy').default(false),
  autoDispatchEffortGate:        text('auto_dispatch_effort_gate').default('quick_only'),
  // 'quick_only' | 'quick_and_medium' | 'all'
  autoDispatchMaxPerRun:         integer('auto_dispatch_max_per_run').default(3),
  autoDispatchSkipSecurity:      boolean('auto_dispatch_skip_security').default(true),
  autoDispatchAccuracyThreshold: integer('auto_dispatch_accuracy_threshold').default(0),
  // 0 = disabled; 50/80 = min success rate required before auto-dispatching that impactType
})

// ─── Repositories ─────────────────────────────────────────────────────────────

export const repositories = pgTable('repositories', {
  id: serial('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  githubId: integer('github_id').notNull(),
  name: text('name').notNull(),
  owner: text('owner').notNull(),
  fullName: text('full_name').notNull(),
  visibility: text('visibility').notNull().default('public'), // public | private | internal
  description: text('description'),
  defaultBranch: text('default_branch').default('main'),
  homepage: text('homepage'),
  stars: integer('stars').default(0),
  forks: integer('forks').default(0),
  language: text('language'),
  isArchived: boolean('is_archived').default(false),
  isFork: boolean('is_fork').default(false),
  isRevenueGenerating: boolean('is_revenue_generating').default(false),
  tags: text('tags').array().default([]),
  // Phase 11: Repository lifecycle status
  lifecycleStatus: text('lifecycle_status').default('maintaining'),
  // idea | building | beta | production | growing | maintaining | sunsetting | archived
  // Phase 21: Purpose field + Focus flag
  purpose: text('purpose'),
  // Revenue | Learning | Consulting | Experiment | Open Source | Client Work | Portfolio | Infrastructure
  isFocused: boolean('is_focused').default(false),
  // Phase 23: Itemized cost tracking
  costItems: jsonb('cost_items').$type<Array<{ label: string; amount: number }>>(),
  // Phase 26: Opportunity vs Effort Matrix
  estimatedEffort: text('estimated_effort').default('medium'), // low | medium | high
  // Phase 27: Idea Graveyard
  abandonmentReason: text('abandonment_reason'),
  // Phase 37: Stripe product mapping
  stripeProductId: text('stripe_product_id'),
  // The owner let the factory work on this repo from RepoHQ ("Let the factory work on this repo"), on top
  // of factory/factory.config.json's allowlist. The factory reads it each cycle (factory/lib/sink.ts).
  factoryEnabled: boolean('factory_enabled').notNull().default(false),
  // No demand | Too competitive | Too much maintenance | Lost interest | Merged | Pivoted,
  // Revenue & cost fields (Phase 3)
  mrr: numeric('mrr', { precision: 10, scale: 2 }).default('0'),
  arr: numeric('arr', { precision: 10, scale: 2 }).default('0'),
  monthlyCost: numeric('monthly_cost', { precision: 10, scale: 2 }).default('0'),
  aiSummary: jsonb('ai_summary'), // { what_it_does, maturity, risk, recommendations[] }
  aiSummaryGeneratedAt: timestamp('ai_summary_generated_at', { mode: 'date' }),
  // Phase 5: Deep Claude analysis
  claudeAnalysis: jsonb('claude_analysis'), // { architecture, security, quality, techDebt, recommendations, score }
  claudeAnalysisAt: timestamp('claude_analysis_at', { mode: 'date' }),
  // Phase 54-T1: Cached coding brief — written after each sync, served to MCP (get_coding_brief)
  cachedBrief: jsonb('cached_brief').$type<{ raw: string; generatedAt: string } | null>(),
  // Phase 54-T4: Weekly distillation of agent_attempt events, written by the Monday digest cron
  attemptSummary: jsonb('attempt_summary').$type<{
    generatedAt: string
    byAction: Array<{ action: string; successRate: number; total: number; commonFailure: string | null }>
  } | null>(),
  createdAt: timestamp('created_at', { mode: 'date' }).notNull(),
  updatedAt: timestamp('updated_at', { mode: 'date' }).notNull(),
  syncedAt: timestamp('synced_at', { mode: 'date' }).defaultNow(),
}, (table) => [
  index('repos_user_id_idx').on(table.userId),
  uniqueIndex('repos_github_id_idx').on(table.githubId),
])

// ─── Repository Metrics ───────────────────────────────────────────────────────

export const repositoryMetrics = pgTable('repository_metrics', {
  id: serial('id').primaryKey(),
  repoId: integer('repo_id').notNull().references(() => repositories.id, { onDelete: 'cascade' }).unique(),
  healthScore: real('health_score').default(0),
  activityScore: real('activity_score').default(0),
  securityScore: real('security_score').default(100),
  documentationScore: real('documentation_score').default(0),
  testingScore: real('testing_score').default(0),
  dependencyScore: real('dependency_score').default(50),
  qualityScore: real('quality_score').default(70),
  lastCommit: timestamp('last_commit', { mode: 'date' }),
  lastPush: timestamp('last_push', { mode: 'date' }),
  openIssues: integer('open_issues').default(0),
  openPrs: integer('open_prs').default(0),
  weeklyCommits: integer('weekly_commits').default(0),
  monthlyCommits: integer('monthly_commits').default(0),
  quarterlyCommits: integer('quarterly_commits').default(0),
  activityStatus: text('activity_status').default('unknown'), // Actively Maintained | Low Activity | Dormant | Abandoned
  buildStatus: text('build_status'), // success | failure | cancelled | in_progress | null
  opportunityScore: real('opportunity_score').default(0), // Phase 4: 0-100 weighted score
  weeklyCommitData: jsonb('weekly_commit_data'), // last 13 weeks: [{ week: timestamp, total: number }]
  // Phase 22: Archive candidate score
  archiveScore: real('archive_score').default(0), // 0-100: higher = stronger archive candidate
  // Phase 15: Repository Valuation
  estimatedValue: integer('estimated_value').default(0),   // USD
  // Phase 29: internal deps — names of repos in this portfolio that this repo depends on
  internalDeps: jsonb('internal_deps').$type<string[]>(),
  // Phase 33: external deps — prominent shared third-party packages (see PROMINENT_EXTERNAL_DEPS)
  externalDeps: jsonb('external_deps').$type<string[]>(),
  valuationConfidence: text('valuation_confidence').default('none'), // none|very_low|low|medium|high
  valuationMethod: text('valuation_method').default('signal_based'), // saas_multiple|signal_based|archived
  calculatedAt: timestamp('calculated_at', { mode: 'date' }).defaultNow(),
}, (table) => [
  index('metrics_repo_id_idx').on(table.repoId),
])

// ─── Tech Stack ───────────────────────────────────────────────────────────────

export const techStack = pgTable('tech_stack', {
  id: serial('id').primaryKey(),
  repoId: integer('repo_id').notNull().references(() => repositories.id, { onDelete: 'cascade' }).unique(),
  frontend: text('frontend'),   // Next.js | React | Vue | etc.
  backend: text('backend'),     // Express | Node | Server Actions | etc.
  database: text('database'),   // PostgreSQL | MySQL | MongoDB | etc.
  hosting: text('hosting'),     // Vercel | AWS | Render | etc.
  language: text('language'),   // TypeScript | JavaScript | Python | etc.
  testing: text('testing'),     // Jest | Vitest | Cypress | etc.
  analytics: text('analytics'), // PostHog | Mixpanel | Vercel Analytics | etc.
  aiTools: text('ai_tools'),    // Claude | OpenAI | etc.
  ciCd: text('ci_cd'),          // GitHub Actions | CircleCI | etc.
  detectedAt: timestamp('detected_at', { mode: 'date' }).defaultNow(),
})

// ─── Deployments ──────────────────────────────────────────────────────────────

export const deployments = pgTable('deployments', {
  id: serial('id').primaryKey(),
  repoId: integer('repo_id').notNull().references(() => repositories.id, { onDelete: 'cascade' }),
  url: text('url').notNull(),
  provider: text('provider'), // vercel | netlify | render | railway | github-pages | custom
  name: text('name'), // optional display name (e.g. "Production", "Preview")
  status: text('status').default('unknown'), // healthy | slow | down | unknown
  lastChecked: timestamp('last_checked', { mode: 'date' }),
  responseTimeMs: integer('response_time_ms'),
  sslValid: boolean('ssl_valid'),
  sslExpiry: timestamp('ssl_expiry', { mode: 'date' }),
  httpStatus: integer('http_status'),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow(),
}, (table) => [
  index('deployments_repo_id_idx').on(table.repoId),
])

// ─── Security Findings ────────────────────────────────────────────────────────

export const securityFindings = pgTable('security_findings', {
  id: serial('id').primaryKey(),
  repoId: integer('repo_id').notNull().references(() => repositories.id, { onDelete: 'cascade' }),
  githubAlertId: integer('github_alert_id'),
  type: text('type').notNull(), // dependabot | secret | vulnerability | license
  severity: text('severity').notNull(), // critical | high | medium | low | info
  title: text('title').notNull(),
  description: text('description'),
  packageName: text('package_name'),
  state: text('state').default('open'), // open | dismissed | fixed
  dismissedAt: timestamp('dismissed_at', { mode: 'date' }),
  fixedAt: timestamp('fixed_at', { mode: 'date' }),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow(),
}, (table) => [
  index('security_repo_id_idx').on(table.repoId),
  index('security_severity_idx').on(table.severity),
  index('security_state_idx').on(table.state),
])

// ─── Scans ────────────────────────────────────────────────────────────────────

export const scans = pgTable('scans', {
  id: serial('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  type: text('type').notNull(), // sync | security | deployment | ai
  status: text('status').default('pending'), // pending | running | complete | failed
  totalRepos: integer('total_repos').default(0),
  processedRepos: integer('processed_repos').default(0),
  error: text('error'),
  startedAt: timestamp('started_at', { mode: 'date' }).defaultNow(),
  completedAt: timestamp('completed_at', { mode: 'date' }),
}, (table) => [
  index('scans_user_id_idx').on(table.userId),
])

// ─── AI Summary Job Queue ───────────────────────────────────────────────────

export const aiSummaryJobs = pgTable('ai_summary_jobs', {
  id: serial('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  repoId: integer('repo_id').references(() => repositories.id, { onDelete: 'set null' }),
  status: text('status').default('queued'), // queued | processing | done | failed
  attempts: integer('attempts').default(0),
  error: text('error'),
  payload: jsonb('payload'),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow(),
  updatedAt: timestamp('updated_at', { mode: 'date' }),
}, (t) => [
  index('ai_jobs_user_idx').on(t.userId),
  index('ai_jobs_status_idx').on(t.status),
])

// ─── Health Score History (Phase 9 — drift detection) ────────────────────────

/**
 * System events (docs/logging.md): one log of every part of the system — RepoHQ, the factory, the idea
 * pipeline, the local AI stack, OpenClaw, launchd jobs, GitHub Actions crons. Shipped by the collector
 * (factory/system/collector.ts) from ~/.system-events/events.jsonl plus its own probes. Kept 90 days.
 */
export const systemEvents = pgTable('system_events', {
  id: serial('id').primaryKey(),
  ts: timestamp('ts', { mode: 'date', withTimezone: true }).notNull(),
  system: text('system').notNull(),       // repohq | factory | idea-factory | ai-stack | openclaw | launchd | github …
  component: text('component').notNull(), // pipeline, worker, litellm, cron:idea-to-repo …
  event: text('event').notNull(),
  status: text('status').notNull(),       // ok | fail | start | skipped | info
  level: text('level').notNull(),         // info | warn | error
  message: text('message').notNull(),
  runId: text('run_id'),
  subject: jsonb('subject'),              // {repo, idea, pr}
  data: jsonb('data'),
  durationMs: integer('duration_ms'),
  host: text('host'),
  fingerprint: text('fingerprint').notNull(), // system:component:event — what alerts group by
}, (table) => [
  index('system_events_ts_idx').on(table.ts),
  index('system_events_system_ts_idx').on(table.system, table.ts),
  index('system_events_fingerprint_ts_idx').on(table.fingerprint, table.ts),
])

/**
 * Where the owner's secrets live (Settings → Keys): one row per Mac, replaced by `~/ai-stack/bin/secrets sync`.
 * Names, file places, keychain service names and cloud env NAMES only; never a value or a fingerprint.
 */
export const secretInventory = pgTable('secret_inventory', {
  host: text('host').primaryKey(),
  takenAt: timestamp('taken_at', { mode: 'date', withTimezone: true }).notNull(),
  entries: jsonb('entries').notNull(),   // SecretEntry[] (src/lib/secrets/inventory.ts)
  cloud: jsonb('cloud').notNull(),       // {vercel, github, gcp, neon}: names only
  keychain: jsonb('keychain').notNull(), // keychain service names this system owns
  blocked: jsonb('blocked').notNull(),   // paths the scan couldn't read
  hostChecks: jsonb('host_checks'),      // HostCheck[]: FileVault, firewall, network exposure, updates (no secrets)
})

/**
 * Demand signals from idea landing pages (the idea pipeline's validation step, docs/idea-factory.md):
 * a page view or a waitlist signup per idea slug. Written by the public POST /api/ideas/signal; read by
 * the idea pipeline (validation decisions) and the morning report. Not tied to a user: ideas are the
 * owner's, and visitors are anonymous apart from the email they choose to leave.
 */
export const ideaSignals = pgTable('idea_signals', {
  id: serial('id').primaryKey(),
  slug: text('slug').notNull(),
  kind: text('kind').notNull(), // view | signup
  email: text('email'),         // signups only
  ipHash: text('ip_hash'),      // HMAC of the client IP: unique visitors and rate limits, never the IP
  referrer: text('referrer'),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
}, (table) => [
  index('idea_signals_slug_kind_idx').on(table.slug, table.kind),
  index('idea_signals_ip_created_idx').on(table.ipHash, table.createdAt),
])

/**
 * The idea pipeline's record of each idea (idea-factory `ideas/<slug>/`), mirrored here by the
 * pipeline every tick so the Ideas page can show it: idea.json, state.json, review.json and the
 * markdown docs. idea-factory writes, RepoHQ only reads. Owner-only, like idea_signals.
 */
export const ideas = pgTable('ideas', {
  slug: text('slug').primaryKey(),
  title: text('title').notNull(),
  stage: text('stage').notNull(),          // idea | validate | build | repo | building | live | pass
  idea: jsonb('idea').notNull(),           // idea.json: oneLiner, tags, effort, confidence, sources …
  state: jsonb('state').notNull(),         // state.json: review summary, page, signals, validation, repo, build …
  review: jsonb('review'),                 // review.json: forcing questions, risks, kill criteria, landing, launch
  docs: jsonb('docs').notNull(),           // { research, prd, roadmap, review, launch, build } markdown
  notionUrl: text('notion_url'),          // legacy: the idea's Notion row before 2026-10-12; no longer written or read
  hash: text('hash').notNull(),            // of the synced content: the pipeline skips unchanged ideas
  updatedAt: timestamp('updated_at', { mode: 'date', withTimezone: true }),   // state.updatedAt
  syncedAt: timestamp('synced_at', { mode: 'date', withTimezone: true }).defaultNow().notNull(),
})

/**
 * The owner's Build / Demand test / Pass decisions from the Ideas page, the board the idea pipeline
 * follows. It applies pending ones on its next tick (idea-factory applyDecision).
 * pending → applied | failed | cancelled.
 */
export const ideaDecisions = pgTable('idea_decisions', {
  id: serial('id').primaryKey(),
  slug: text('slug').notNull(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  decision: text('decision').notNull(),    // build | validate | pass
  note: text('note'),
  status: text('status').notNull().default('pending'),
  result: text('result'),                  // what the pipeline did, or why it couldn't
  createdAt: timestamp('created_at', { mode: 'date', withTimezone: true }).defaultNow().notNull(),
  appliedAt: timestamp('applied_at', { mode: 'date', withTimezone: true }),
}, (table) => [
  index('idea_decisions_slug_created_idx').on(table.slug, table.createdAt),
  index('idea_decisions_status_idx').on(table.status),
])

/**
 * Ideas the owner submits on the Ideas page for research. The idea pipeline moves each pending one
 * into its research queue (idea-factory seeds.jsonl, the same queue as "idea: …" on Slack/WhatsApp)
 * on its next tick, and marks it researched once the daily research run has written it up.
 * pending → queued → researched | failed; pending ones can be cancelled.
 */
export const ideaSeeds = pgTable('idea_seeds', {
  id: serial('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  text: text('text').notNull(),
  status: text('status').notNull().default('pending'),
  seedId: text('seed_id'),                 // idea-factory's seed id once queued
  slug: text('slug'),                      // the idea it became
  result: text('result'),
  createdAt: timestamp('created_at', { mode: 'date', withTimezone: true }).defaultNow().notNull(),
  queuedAt: timestamp('queued_at', { mode: 'date', withTimezone: true }),
  researchedAt: timestamp('researched_at', { mode: 'date', withTimezone: true }),
}, (table) => [
  index('idea_seeds_status_idx').on(table.status),
])

/**
 * "Start build now" on the Ideas page: build an approved idea's next milestone now. The idea pipeline
 * starts pending ones, oldest first, on its next tick with a free build slot (up to
 * policy.build.concurrency.max at once, no daily cap) and records the outcome here.
 * pending → running → done | failed; pending ones can be cancelled. `result` says why one is waiting.
 */
export const ideaBuildRequests = pgTable('idea_build_requests', {
  id: serial('id').primaryKey(),
  slug: text('slug').notNull(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  milestone: text('milestone'),            // M1, M2 … : the page's guess, then what the pipeline built
  note: text('note'),                      // for the builder, with the PRD
  status: text('status').notNull().default('pending'),
  result: text('result'),
  prUrl: text('pr_url'),
  engine: text('engine'),                  // e.g. "claude-opus-5-5 · xhigh", or "free pool (…)"
  createdAt: timestamp('created_at', { mode: 'date', withTimezone: true }).defaultNow().notNull(),
  startedAt: timestamp('started_at', { mode: 'date', withTimezone: true }),
  finishedAt: timestamp('finished_at', { mode: 'date', withTimezone: true }),
}, (table) => [
  index('idea_build_requests_status_idx').on(table.status),
  index('idea_build_requests_slug_created_idx').on(table.slug, table.createdAt),
])

/** The idea pipeline's heartbeat and policy, one row (id 'main'), written every tick. */
export const ideaPipeline = pgTable('idea_pipeline', {
  id: text('id').primaryKey(),
  tickAt: timestamp('tick_at', { mode: 'date', withTimezone: true }).notNull(),
  ok: boolean('ok').notNull(),
  errors: jsonb('errors'),                 // string[] from the last tick
  policy: jsonb('policy'),                 // policy.json: build cap, validation thresholds
})

/**
 * Autonomous factory job record (roadmap Phase 79): one row per factory attempt, mirrored from
 * the local ledger by factory/lib/sink.ts. `parentJobId` links an escalation (M0 failed → M1).
 * The ledger stays the source of truth; this table is what RepoHQ queries for KPIs.
 */
export const agentJobs = pgTable('agent_jobs', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  repoId: integer('repo_id').references(() => repositories.id, { onDelete: 'set null' }),
  repo: text('repo').notNull(),
  parentJobId: text('parent_job_id'),
  runId: text('run_id').notNull(),
  taskKind: text('task_kind').notNull(),
  pipeline: text('pipeline'),
  tier: text('tier').notNull(),
  model: text('model').notNull(),
  harness: text('harness').notNull(),
  isolation: text('isolation'),
  status: text('status').notNull(),
  reason: text('reason'),
  requests: integer('requests'),
  inputTokens: integer('input_tokens').default(0),
  outputTokens: integer('output_tokens').default(0),
  costUsd: real('cost_usd').default(0),
  durationMs: integer('duration_ms'),
  reported: boolean('reported').default(false),
  prUrl: text('pr_url'),
  adversaryModel: text('adversary_model'),
  adversaryVerdict: text('adversary_verdict'),
  outcome: text('outcome'),
  humanCommits: integer('human_commits'),
  /** Owner's 0–5 rating from the PR's `value:N` label (src/lib/agents/pr-value.ts); null = unrated. */
  value: integer('value'),
  startedAt: timestamp('started_at', { mode: 'date' }).notNull(),
  resolvedAt: timestamp('resolved_at', { mode: 'date' }),
  /** The agent_requests row this attempt served (Phase 81); null for sensed work. */
  requestId: text('request_id'),
}, (table) => [
  index('agent_jobs_user_started_idx').on(table.userId, table.startedAt),
  index('agent_jobs_request_idx').on(table.requestId),
])

// ─── Agent HQ queue (Phase 81 — docs/agent-hq-migration-prd.md §5) ───────────
// Mirrored for the factory's own migration runner in factory/sql/0002_agent_hq_queue.sql.

/**
 * One row per request to the factory, from any source (Run agent, gstack launcher, auto-dispatch,
 * MCP, OpenClaw). The source of truth for what was asked and how it ended: the BullMQ job only
 * carries this id (jobId = id), and every related portfolio_events row has metadata.taskId = id.
 *   status: queued → running → pr | verified | reported | rejected | failed;  queued → cancelled;
 *           running → queued when deferred (free quota out, on battery, daily PR cap)
 */
export const agentRequests = pgTable('agent_requests', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  repoId: integer('repo_id').references(() => repositories.id, { onDelete: 'set null' }),
  repo: text('repo').notNull(),                 // owner/name — must be on the factory allowlist
  mode: text('mode').notNull(),                 // fix | report
  skill: text('skill'),                         // gstack skill it came from (UI label), if any
  objective: text('objective').notNull(),
  source: text('source').notNull(),             // ui-advisor | ui-skill | auto-dispatch | mcp | openclaw
  status: text('status').notNull().default('queued'),
  prUrl: text('pr_url'),
  findings: text('findings'),                   // report mode: the structured report (markdown)
  reason: text('reason'),                       // why it failed / was rejected / is waiting
  runId: text('run_id'),                        // factory ledger run that served it
  attempts: integer('attempts').notNull().default(0), // times the worker picked it up
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  claimedAt: timestamp('claimed_at', { mode: 'date' }),
  resolvedAt: timestamp('resolved_at', { mode: 'date' }),
  updatedAt: timestamp('updated_at', { mode: 'date' }).defaultNow().notNull(),
}, (table) => [
  index('agent_requests_user_status_idx').on(table.userId, table.status),
  index('agent_requests_repo_created_idx').on(table.repoId, table.createdAt),
])

export type AgentRequest = typeof agentRequests.$inferSelect

/**
 * One row per automated run — factory jobs (cycle, request, report, scout) and the Vercel cron
 * routes alike. The heartbeat behind the Agents page and the freshness check. System-wide cron
 * runs have no user.
 */
export const automationRuns = pgTable('automation_runs', {
  id: text('id').primaryKey(),
  userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),        // factory-cycle | factory-request | factory-report | factory-scout | cron:<route>
  trigger: text('trigger').notNull(),  // schedule | manual | request
  requestId: text('request_id'),
  jobId: text('job_id'),               // BullMQ job id
  status: text('status').notNull(),    // running | ok | skipped | failed
  summary: jsonb('summary'),
  error: text('error'),
  startedAt: timestamp('started_at', { mode: 'date' }).defaultNow().notNull(),
  finishedAt: timestamp('finished_at', { mode: 'date' }),
}, (table) => [
  index('automation_runs_started_idx').on(table.startedAt),
  index('automation_runs_kind_started_idx').on(table.kind, table.startedAt),
])

export type AutomationRun = typeof automationRuns.$inferSelect

/**
 * Server errors from pages, server components and actions (src/instrumentation.ts): route pattern and a cleaned
 * message, never request data. GET /api/health reports the last hour to the collector. Kept 7 days.
 */
export const serverErrors = pgTable('server_errors', {
  id: serial('id').primaryKey(),
  at: timestamp('at', { mode: 'date', withTimezone: true }).defaultNow().notNull(),
  kind: text('kind').notNull(),   // render | route | action | proxy
  route: text('route').notNull(),
  message: text('message').notNull(),
}, (table) => [
  index('server_errors_at_idx').on(table.at),
])

/** Step timeline of a run (claimed → clone → checks → tier attempt → judge → PR …). Kept 90 days. */
export const traceEvents = pgTable('trace_events', {
  id: serial('id').primaryKey(),
  runId: text('run_id').notNull().references(() => automationRuns.id, { onDelete: 'cascade' }),
  requestId: text('request_id'),
  jobId: text('job_id'),               // agent_jobs.id of the attempt this step belongs to
  at: timestamp('at', { mode: 'date' }).defaultNow().notNull(),
  step: text('step').notNull(),
  status: text('status').notNull(),    // start | ok | fail | info
  detail: text('detail'),
  data: jsonb('data'),
  durationMs: integer('duration_ms'),
}, (table) => [
  index('trace_events_run_at_idx').on(table.runId, table.at),
  index('trace_events_request_idx').on(table.requestId),
])

export type TraceEvent = typeof traceEvents.$inferSelect

export const healthScoreHistory = pgTable('health_score_history', {
  id: serial('id').primaryKey(),
  repoId: integer('repo_id').notNull().references(() => repositories.id, { onDelete: 'cascade' }),
  healthScore: real('health_score').notNull(),
  activityScore: real('activity_score'),
  securityScore: real('security_score'),
  recordedDate: date('recorded_date').notNull(),  // deduplication key: one row per repo per day
  recordedAt: timestamp('recorded_at', { mode: 'date' }).defaultNow(),
}, (table) => [
  uniqueIndex('hsh_repo_date_idx').on(table.repoId, table.recordedDate),
  index('hsh_repo_id_idx').on(table.repoId),
])

/**
 * The factory's weekly code-health scorecard per repo (factory/lib/erosion.ts): long functions, duplicated
 * blocks and large files, measured from a fresh clone. The factory writes it (factory/lib/sink.ts
 * mirrorErosion) and the repo page shows the trend. The ledger stays the source of truth; one row per repo
 * per day. Apply: npm run factory:migrate (factory/sql/0006_code_erosion.sql).
 */
export const codeErosion = pgTable('code_erosion', {
  id: serial('id').primaryKey(),
  repoId: integer('repo_id').notNull().references(() => repositories.id, { onDelete: 'cascade' }),
  recordedDate: date('recorded_date').notNull(),
  recordedAt: timestamp('recorded_at', { mode: 'date', withTimezone: true }).notNull(),
  score: integer('score').notNull(),          // longFunctions + duplicateBlocks + largeFiles
  longFunctions: integer('long_functions').notNull(),
  duplicateBlocks: integer('duplicate_blocks').notNull(),
  largeFiles: integer('large_files').notNull(),
  files: integer('files').notNull(),
  lines: integer('lines').notNull(),
  added7d: integer('added_7d').notNull(),
  deleted7d: integer('deleted_7d').notNull(),
  // The worst spots: {largest, longest, duplicateExample} (ErosionMetrics), paths inside the repo only.
  details: jsonb('details'),
}, (table) => [
  uniqueIndex('code_erosion_repo_date_idx').on(table.repoId, table.recordedDate),
])

// ─── Digests (Phase 8 — weekly triage briefing) ───────────────────────────────

export const digests = pgTable('digests', {
  id: serial('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  content: jsonb('content').notNull(),         // DigestContent: { summary, priorities[], generatedAt }
  advisorContent: jsonb('advisor_content'),    // AdvisorContent: { headline, actions[], portfolioInsight }
  ceoReport: jsonb('ceo_report'),              // Phase 24: CeoReportContent
  // Phase 54-T2: Memoised repo context passed to advisor prompt (invalidated on sync)
  advisorRepoSnapshot: jsonb('advisor_repo_snapshot').$type<{ repoLines: string; generatedAt: string } | null>(),
  generatedAt: timestamp('generated_at', { mode: 'date' }).defaultNow(),
}, (table) => [
  index('digests_user_id_idx').on(table.userId),
])

// ─── Goals (Phase 17) ────────────────────────────────────────────────────────

export const goals = pgTable('goals', {
  id: serial('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  type: text('type').notNull(), // mrr | health_avg | repos_live | revenue_repos | custom
  name: text('name').notNull(),
  targetValue: real('target_value').notNull(),
  currentValue: real('current_value').default(0),
  unit: text('unit').default(''),   // '$', 'repos', 'score', or custom label
  deadline: date('deadline'),       // optional target date YYYY-MM-DD
  notes: text('notes'),
  isActive: boolean('is_active').default(true),
  completedAt: timestamp('completed_at', { mode: 'date' }),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow(),
}, (table) => [
  index('goals_user_id_idx').on(table.userId),
])

// ─── Portfolio Score History (Phase 30) ──────────────────────────────────────

export const portfolioScoreHistory = pgTable('portfolio_score_history', {
  id: serial('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  score: real('score').notNull(),            // 0-100 composite
  avgHealth: real('avg_health'),
  activityRatio: real('activity_ratio'),     // % of repos Actively Maintained
  revenueScore: real('revenue_score'),
  diversityScore: real('diversity_score'),
  recordedDate: date('recorded_date').notNull(),
}, (table) => [
  uniqueIndex('psh_user_date_idx').on(table.userId, table.recordedDate),
  index('psh_user_id_idx').on(table.userId),
])

// ─── Portfolio Events (Phase 28 — Personal Changelog) ────────────────────────

export const portfolioEvents = pgTable('portfolio_events', {
  id: serial('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  repoId: integer('repo_id').references(() => repositories.id, { onDelete: 'set null' }),
  eventType: text('event_type').notNull(),
  // repo_created | repo_archived | mrr_changed | health_milestone | first_revenue | manual_milestone
  title: text('title').notNull(),
  description: text('description'),
  metadata: jsonb('metadata'), // e.g. { from: 0, to: 50 } for mrr_changed, { threshold: 80 } for health_milestone
  dedupKey: text('dedup_key'), // nullable — unique per (userId, dedupKey) to prevent duplicate one-time events
  occurredAt: timestamp('occurred_at', { mode: 'date' }).defaultNow().notNull(),
}, (table) => [
  index('events_user_id_idx').on(table.userId),
  index('events_occurred_at_idx').on(table.occurredAt),
  uniqueIndex('events_user_dedup_idx').on(table.userId, table.dedupKey),
])

// ─── Notifications (Phase 49 — Push Notifications) ───────────────────────────

export const notifications = pgTable('notifications', {
  id: serial('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  repoId: integer('repo_id').references(() => repositories.id, { onDelete: 'set null' }),
  // health_alert | agent_pr_ready | agent_pr_merged | agent_failed | security_critical
  eventType: text('event_type').notNull(),
  title: text('title').notNull(),
  body: text('body'),
  metadata: jsonb('metadata'),
  readAt: timestamp('read_at', { mode: 'date' }),
  createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
}, (table) => [
  index('notif_user_id_idx').on(table.userId),
  index('notif_created_at_idx').on(table.createdAt),
])

export type Notification = typeof notifications.$inferSelect

// ─── Relations ────────────────────────────────────────────────────────────────

export const usersRelations = relations(users, ({ many }) => ({
  repositories: many(repositories),
  scans: many(scans),
  portfolioEvents: many(portfolioEvents),
  portfolioScoreHistory: many(portfolioScoreHistory),
  notifications: many(notifications),
}))

export const repositoriesRelations = relations(repositories, ({ one, many }) => ({
  user: one(users, { fields: [repositories.userId], references: [users.id] }),
  metrics: one(repositoryMetrics, { fields: [repositories.id], references: [repositoryMetrics.repoId] }),
  techStack: one(techStack, { fields: [repositories.id], references: [techStack.repoId] }),
  deployments: many(deployments),
  securityFindings: many(securityFindings),
}))

export const repositoryMetricsRelations = relations(repositoryMetrics, ({ one }) => ({
  repository: one(repositories, { fields: [repositoryMetrics.repoId], references: [repositories.id] }),
}))

export const techStackRelations = relations(techStack, ({ one }) => ({
  repository: one(repositories, { fields: [techStack.repoId], references: [repositories.id] }),
}))

export const deploymentsRelations = relations(deployments, ({ one }) => ({
  repository: one(repositories, { fields: [deployments.repoId], references: [repositories.id] }),
}))

export const securityFindingsRelations = relations(securityFindings, ({ one }) => ({
  repository: one(repositories, { fields: [securityFindings.repoId], references: [repositories.id] }),
}))

export const scansRelations = relations(scans, ({ one }) => ({
  user: one(users, { fields: [scans.userId], references: [users.id] }),
}))

export const healthScoreHistoryRelations = relations(healthScoreHistory, ({ one }) => ({
  repository: one(repositories, { fields: [healthScoreHistory.repoId], references: [repositories.id] }),
}))

export const digestsRelations = relations(digests, ({ one }) => ({
  user: one(users, { fields: [digests.userId], references: [users.id] }),
}))

export const goalsRelations = relations(goals, ({ one }) => ({
  user: one(users, { fields: [goals.userId], references: [users.id] }),
}))

export const portfolioScoreHistoryRelations = relations(portfolioScoreHistory, ({ one }) => ({
  user: one(users, { fields: [portfolioScoreHistory.userId], references: [users.id] }),
}))

export const portfolioEventsRelations = relations(portfolioEvents, ({ one }) => ({
  user: one(users, { fields: [portfolioEvents.userId], references: [users.id] }),
  repository: one(repositories, { fields: [portfolioEvents.repoId], references: [repositories.id] }),
}))

export const notificationsRelations = relations(notifications, ({ one }) => ({
  user: one(users, { fields: [notifications.userId], references: [users.id] }),
  repository: one(repositories, { fields: [notifications.repoId], references: [repositories.id] }),
}))

// ─── Types ────────────────────────────────────────────────────────────────────

export type User = typeof users.$inferSelect
export type Repository = typeof repositories.$inferSelect
export type RepositoryMetrics = typeof repositoryMetrics.$inferSelect
export type TechStack = typeof techStack.$inferSelect
export type Deployment = typeof deployments.$inferSelect
export type SecurityFinding = typeof securityFindings.$inferSelect
export type Scan = typeof scans.$inferSelect
export type InsertRepository = typeof repositories.$inferInsert
export type InsertRepositoryMetrics = typeof repositoryMetrics.$inferInsert
export type InsertTechStack = typeof techStack.$inferInsert
export type InsertDeployment = typeof deployments.$inferInsert
export type InsertSecurityFinding = typeof securityFindings.$inferInsert
export type HealthScoreHistory = typeof healthScoreHistory.$inferSelect
export type Digest = typeof digests.$inferSelect
export type Goal = typeof goals.$inferSelect
export type InsertGoal = typeof goals.$inferInsert

// Phase 21/22/23/24 convenience types
export type RepoPurpose =
  | 'Revenue'
  | 'Learning'
  | 'Consulting'
  | 'Experiment'
  | 'Open Source'
  | 'Client Work'
  | 'Portfolio'
  | 'Infrastructure'
  | 'Reference'

export type CostItem = { label: string; amount: number }
export type PortfolioScoreHistory = typeof portfolioScoreHistory.$inferSelect
export type PortfolioEvent = typeof portfolioEvents.$inferSelect
export type InsertPortfolioEvent = typeof portfolioEvents.$inferInsert
