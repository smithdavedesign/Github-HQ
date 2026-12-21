/**
 * Morning report — one update per gstack role, built from the factory's own records.
 * Pure: data in, email out. Every number comes from the ledger / live probes; the
 * optional one-line role headlines (written by the local model) only rephrase them.
 */
import type { ModelTier } from '../../src/lib/agents/model-router'
import { systemHealthLines, type SystemHealth } from './system-health'
import type { Capability, CapabilityStage } from './config'
import { ladderStatus } from './ladder'
import { erosionLines } from './erosion'
import { evalCandidateLines, evalCandidates } from './eval-candidates'
import type { AttemptEntry, AutomergeEntry, CiOracleEntry, LedgerEntry, PostmergeEntry, ResolutionEntry, ReviewEntry, ScanEntry, SignalsEntry, SmokeEntry } from './ledger'
import { NOTHING_WORKABLE, STALE_PR_DAYS, rankOpportunities, type Opportunity } from './sensors'
import { buildName, ideaLines, type IdeaState } from '../context/ideas'
import { firstSaleLines, growthLines, todayLines, type GrowthInput } from '../context/growth'
import { decisionLines, type AgedBlockers, type Blocker } from './blockers'
import { computeFactoryKpis, kpiHeadline } from '../../src/lib/agents/factory-kpis'
import { deadEndKey, deadEnds, latestSignals, toJobRecords } from './ledger'
import { kpiTrend, nightShiftReadiness, readinessLine } from './night-shift'
import { preflightLines, type PreflightCheck } from './preflight'
import { AGING_PR_DAYS, PR_SOURCE_LABEL, prAgeDays, prSource, sortForReview, type OpenPr } from '../../src/lib/agents/open-prs'
import { prValueFromLabels } from '../../src/lib/agents/pr-value'
import { nextActionLines, type FactoryFixKind, type NextActions } from '../../src/lib/portfolio/next-actions'
import { experimentLine } from '../../src/lib/ideas/idea-utils'

export interface ReportInput {
  now: Date
  entries: LedgerEntry[]
  /** Allowlisted repos — scans of repos removed from the allowlist are ignored. */
  repos: string[]
  /** alias → pool id, from the managed LiteLLM block. */
  pool: Record<string, string>
  liteLLMUp: boolean
  openRouterQuota: { remaining: number; limit: number } | null
  copilot: { enabled: boolean; model: string; tasksToday: number; maxTasksPerDay: number; reviewsToday: number; maxReviewsPerDay: number
    /** Premium requests left this month (null = unknown). */
    quota?: { percentRemaining: number; resetDate: string | null } | null }
  prTarget: { min: number; max: number }
  monthToDateUsd: number
  monthlyBudgetUsd: number
  /** Cycle runs in the last 24h (from the launchd logs): exit codes. */
  cycles: { at: string; exit: number | null }[]
  /** Optional one-line headline per role id. */
  headlines?: Partial<Record<RoleId, string>>
  /** Capability stages (promotion ladder, Phase 75). */
  capabilities?: Record<Capability, CapabilityStage>
  /** Disabled workflows, stale RepoHQ data, failing or stuck agent requests (factory/lib/system-health.ts). */
  systemHealth?: SystemHealth
  /** Every open PR across the owner's repos (`gh search prs`); null = the search failed, absent = not gathered. */
  openPrsAll?: OpenPr[] | null
  /** The owner's GitHub login, to tell their own PRs from contributors'. */
  ownerLogin?: string | null
  /** "What should I do next?" from RepoHQ's repo data (src/lib/portfolio/next-actions.ts). */
  nextActions?: NextActions | null
  /** What the night shift depends on, checked at report time (factory/lib/preflight.ts). */
  preflight?: PreflightCheck[]
  /** Idea pipeline lifecycle records (idea-factory ideas/<slug>/state.json): stage, demand signal, revenue. */
  ideas?: IdeaState[]
  /** The growth loop's focus, launch kits and logs (factory/context/growth.ts): the Today and Growth sections. */
  growth?: GrowthInput
  /** The system log (factory/system): failing-now and 24h counts across every system. */
  systemEvents?: SystemEventsSummary | null
  /** The factory's autonomy settings (config `autonomy`): whether it merges its own PRs and reverts what breaks. */
  autonomy?: { merge: boolean; revert: boolean; protectedPaths: string[] }
  /** File names in factory/judge-fixtures/ (eval candidates already covered are left out). */
  judgeFixtures?: string[]
  /** Today's blockers by age (factory/lib/blockers.ts, from reportBlockers below): older ones become decisions. */
  blockers?: AgedBlockers
}

export type RoleId = 'sale' | 'decide' | 'overnight' | 'today' | 'ideas' | 'growth' | 'inbox' | 'next' | 'pm' | 'architect' | 'builder' | 'qa' | 'reviewer' | 'security' | 'ops' | 'retro' | 'ladder'

export interface RoleSection {
  id: RoleId
  role: string
  /** gstack skill whose job this role mirrors. */
  skill: string
  title: string
  lines: string[]
}

export interface MorningReport {
  subject: string
  sections: RoleSection[]
  text: string
  html: string
}

const DAY = 86_400_000
const isAttempt = (e: LedgerEntry): e is AttemptEntry => e.type === 'attempt'
const isScan = (e: LedgerEntry): e is ScanEntry => e.type === 'scan'
const since = (iso: string, now: Date, ms: number) => now.getTime() - new Date(iso).getTime() <= ms
const short = (repo: string) => repo.split('/')[1] ?? repo
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

/** Latest scan per repo (allowlisted repos only, when an allowlist is given). */
export function latestScans(entries: LedgerEntry[], repos?: string[]): ScanEntry[] {
  const by = new Map<string, ScanEntry>()
  for (const s of entries.filter(isScan).filter(s => !repos || repos.includes(s.repo))) {
    const prev = by.get(s.repo)
    if (!prev || s.at > prev.at) by.set(s.repo, s)
  }
  return [...by.values()].sort((a, b) => a.repo.localeCompare(b.repo))
}

const KIND_PRIORITY = ['red-ci', 'fix-types', 'lint-autofix', 'fix-lint', 'fix-tests', 'deps-audit', 'docs-readme']
const KIND_LABEL: Record<string, string> = {
  'fix-types': 'fix type errors', 'lint-autofix': 'apply lint autofix', 'fix-lint': 'fix lint errors', 'fix-tests': 'fix failing tests',
  'deps-audit': 'patch vulnerable dependencies', 'docs-readme': 'fill README gaps', 'red-ci': 'fix red CI',
}

/**
 * What the factory can't fix on a repo, for the Chief of Staff's "deserve attention" list: a fix kind
 * that dead-ended in the ledger, or one whose capability isn't at "pr" yet. Pure.
 */
export function factoryCantFixOf(repo: string, dead: Set<string>, capabilities: Record<string, string> | undefined): Partial<Record<FactoryFixKind, string>> {
  const out: Partial<Record<FactoryFixKind, string>> = {}
  for (const kind of ['deps-audit', 'red-ci'] as const) {
    if (dead.has(deadEndKey(repo, kind))) out[kind] = kind === 'deps-audit' ? 'its dependency fixes failed twice: see QA for why' : 'its red-CI fixes failed twice: see QA for why'
    else if (capabilities && capabilities[kind] !== 'pr') out[kind] = `${kind === 'red-ci' ? 'red-CI fixes are' : 'dependency fixes are'} at "${capabilities[kind] ?? 'off'}", not "pr", so it only reports`
  }
  return out
}

/**
 * PM backlog: open work from the latest scans, minus kinds with an open PR and dead ends.
 * Dead ends are skipped by the cycle (and the repo ranker), so listing them read as planned
 * work that never happens (2026-10-11: three "patch vulnerable dependencies" that were dead ends).
 */
export function backlog(entries: LedgerEntry[], repos?: string[], now = new Date()): { repo: string; kind: string }[] {
  const resolved = new Set(entries.filter((e): e is ResolutionEntry => e.type === 'resolution').map(r => r.attemptId))
  const openKinds = new Set(entries.filter(isAttempt).filter(a => a.prUrl && !resolved.has(a.id)).map(a => `${a.repo}:${a.kind}`))
  const dead = deadEnds(entries, now)
  const signals = latestSignals(entries)
  return latestScans(entries, repos)
    // Requests are listed with their outcomes, not as sensed work (an old scan kept showing them).
    .flatMap(s => s.tasks.filter(k => k !== 'owner-requested' && k !== 'owner-report').map(kind => ({ repo: s.repo, kind })))
    .filter(t => !openKinds.has(`${t.repo}:${t.kind}`) && !dead.has(deadEndKey(t.repo, t.kind)))
    // A scan's red CI is stale once newer signals show the base branch green (ai-brand-context,
    // 2026-10-10: a scan from two days earlier kept "fix red CI" at the top of the list).
    .filter(t => t.kind !== 'red-ci' || !signals.has(t.repo) || (signals.get(t.repo)!.redCi?.length ?? 0) > 0)
    .sort((a, b) => KIND_PRIORITY.indexOf(a.kind) - KIND_PRIORITY.indexOf(b.kind) || a.repo.localeCompare(b.repo))
}

export interface SystemEventsSummary {
  hours: number
  counts: Array<{ system: string; status: string; n: number }>
  failingNow: Array<{ fingerprint: string; message: string; ts: string; since?: string }>
}

/**
 * Everything the report shows as failing, as blockers to age (factory/lib/blockers.ts): failing system events,
 * failed preflight checks, and open PRs past AGING_PR_DAYS (the age at which a bot PR pauses its repo). Pure.
 */
export function reportBlockers(input: Pick<ReportInput, 'systemEvents' | 'preflight' | 'openPrsAll' | 'now'>): Blocker[] {
  return [
    ...(input.systemEvents?.failingNow ?? []).map((f): Blocker => ({ key: f.fingerprint, kind: 'system', label: f.fingerprint, detail: f.message, since: f.since })),
    ...(input.preflight ?? []).filter(c => !c.ok).map((c): Blocker => ({ key: `preflight:${c.name}`, kind: 'preflight', label: `preflight ${c.name}`, detail: c.detail, ...(c.fix ? { decision: c.fix } : {}) })),
    ...(input.openPrsAll ?? []).filter(p => prAgeDays(p, input.now) >= AGING_PR_DAYS).map((p): Blocker => ({
      key: `pr:${p.repo}#${p.number}`, kind: 'pr', label: `${short(p.repo)}#${p.number}`, detail: p.title.slice(0, 120), since: p.createdAt.toISOString(), url: p.url,
    })),
  ]
}

/**
 * The system log (docs/logging.md): what's failing right now across every system, and the last day's volume.
 * `aged`: fingerprints that are no longer news (a decision, parked or dropped: factory/lib/blockers.ts), left out
 * of the list and counted in one line.
 */
export function systemEventLines(s: SystemEventsSummary | null | undefined, aged: ReadonlySet<string> = new Set()): string[] {
  if (!s) return []
  const systems = [...new Set(s.counts.map(c => c.system))].sort()
  const fails = (sys: string) => s.counts.filter(c => c.system === sys && c.status === 'fail').reduce((n, c) => n + c.n, 0)
  const total = (sys: string) => s.counts.filter(c => c.system === sys).reduce((n, c) => n + c.n, 0)
  const fresh = s.failingNow.filter(f => !aged.has(f.fingerprint))
  const older = s.failingNow.length - fresh.length
  return [
    fresh.length ? `⚠ Failing now (${fresh.length}):` : older ? 'Failing now: nothing new.' : 'Failing now: nothing, across every system the collector watches.',
    ...fresh.slice(0, 8).map(f => `✗ ${f.fingerprint}: ${f.message.slice(0, 160)}`),
    older ? `${plural(older, 'older failure')} not repeated here: each is a decision at the top, parked or dropped.` : '',
    systems.length ? `System log, last ${s.hours}h: ${systems.map(sys => `${sys} ${total(sys)}${fails(sys) ? ` (${fails(sys)} failed)` : ''}`).join(' · ')}.` : '',
  ].filter(Boolean)
}

/** Preview smoke results (lib/smoke.ts): the app actually loading on each PR's preview, next to production. */
export function smokeLines(smokes: SmokeEntry[]): string[] {
  if (!smokes.length) return []
  const n = (v: SmokeEntry['verdict']) => smokes.filter(s => s.verdict === v).length
  return [
    `Preview smoke (last 24h): ${n('pass')} pass · ${n('fail')} fail · ${n('skipped')} skipped.`,
    ...smokes.filter(s => s.verdict === 'fail').map(s => `✗ ${s.prUrl.replace('https://github.com/', '')}: ${s.reasons[0] ?? 'failed'}`),
  ]
}

/** Cut to at most `max` chars at a sentence end, else a word boundary, marking the cut with "…". */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text
  const head = text.slice(0, max)
  const sentence = head.lastIndexOf('. ')
  if (sentence > max / 2) return head.slice(0, sentence + 1)
  const word = head.lastIndexOf(' ')
  return `${(word > max / 2 ? head.slice(0, word) : head).replace(/[\s,;:(–—-]+$/, '')}…`
}

/**
 * The repos the next cycle will work on. A repo whose every task has an open PR or is a dead
 * end only comes round on age and the cycle skips it, so it's listed apart instead of as a stop
 * on the queue (2026-10-11: three of five "queued" repos had nothing to do).
 */
export function queueLines(ranked: Opportunity[]): string[] {
  const open = ranked.filter(o => !o.blocked)
  const idle = open.filter(o => o.reasons[0] === NOTHING_WORKABLE)
  const queue = open.filter(o => o.reasons[0] !== NOTHING_WORKABLE).slice(0, 5)
  return [
    ...(queue.length ? [`Repo queue for the next cycle: ${queue.map(o => `${short(o.repo)}${o.reasons[0] ? ` (${o.reasons[0]})` : ''}`).join(' → ')}.`] : []),
    ...(idle.length ? [`Waiting on your PR reviews or dead ends, nothing to do: ${idle.map(o => short(o.repo)).join(', ')}.`] : []),
  ]
}

/** Failed attempts, repeats folded into one line with a count, and the rest counted rather than dropped. */
export function rejectionLines(rejections: AttemptEntry[], max = 6): string[] {
  if (rejections.length === 0) return ['Judge rejected nothing in the last 24h.']
  const groups = new Map<string, number>()
  for (const a of rejections) {
    const key = `${short(a.repo)} ${a.kind} (${a.tier}): ${clip(a.reason, 200)}`
    groups.set(key, (groups.get(key) ?? 0) + 1)
  }
  const lines = [...groups.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => (n > 1 ? `${k} ×${n}` : k))
  return [
    `${plural(rejections.length, 'attempt')} rejected by the judge or failed to run:`,
    ...lines.slice(0, max),
    ...(lines.length > max ? [`…and ${lines.length - max} more (see the ledger).`] : []),
  ]
}

export function buildMorningReport(input: ReportInput): MorningReport {
  const { now, entries } = input
  const attempts = entries.filter(isAttempt)
  const last24 = attempts.filter(a => since(a.at, now, DAY))
  const last7 = attempts.filter(a => since(a.at, now, 7 * DAY))
  const resolutions = new Map(entries.filter((e): e is ResolutionEntry => e.type === 'resolution').map(r => [r.attemptId, r]))
  const reviews = new Map(entries.filter((e): e is ReviewEntry => e.type === 'review').map(r => [r.attemptId, r]))
  const openPrs = attempts.filter(a => a.prUrl && !resolutions.has(a.id))
  const newPrs = last24.filter(a => a.prUrl)
  const scans = latestScans(entries, input.repos)
  const todo = backlog(entries, input.repos, now)
  const signals = new Map<string, SignalsEntry>()
  for (const e of entries) if (e.type === 'signals' && input.repos.includes(e.repo) && (!signals.get(e.repo) || e.at > signals.get(e.repo)!.at)) signals.set(e.repo, e)
  const ranked = signals.size ? rankOpportunities(input.repos, entries, [...signals.values()], now, { blockOnStalePrs: true, redCiReportOnly: input.capabilities?.['red-ci'] === 'report' }) : []
  const stale = [...signals.values()].filter(s => s.botPrs?.stale.length)

  const sections: RoleSection[] = []

  // ── First sale, then decisions: the report is ranked by what moves the focus product toward its first sale ──
  const aged = input.blockers
  const agedKeys = new Set([...(aged?.decide ?? []), ...(aged?.parked ?? []), ...(aged?.dropped ?? [])].map(b => b.key))
  const focusSlug = input.growth?.focus.find(s => input.ideas?.some(i => i.slug === s))
  if (input.growth && input.ideas?.length && focusSlug) {
    const inTheWay = [...(aged?.decide ?? []), ...(aged?.fresh ?? [])].filter(b => `${b.key} ${b.label} ${b.detail}`.toLowerCase().includes(focusSlug.toLowerCase()))
    sections.push({ id: 'sale', role: 'First sale', skill: 'the road to revenue', title: 'What stands between the focus product and its first sale', lines: firstSaleLines(input.ideas, input.growth, inTheWay) })
  }
  if (aged && (aged.decide.length || aged.parked.length)) {
    sections.push({ id: 'decide', role: 'Decisions', skill: 'blockers older than 3 days', title: 'One decision each, then they leave the daily report', lines: decisionLines(aged, now) })
  }

  // ── Done overnight: what the agents merged, reverted and decided on their own (autonomy, 2026-10-12) ──
  const overnight = overnightLines(entries, input.ideas ?? [], now)
  if (overnight.length || input.autonomy?.merge) {
    sections.push({ id: 'overnight', role: 'Done overnight', skill: 'autonomy: agents merge their own green PRs and revert what breaks', title: 'What the agents did on their own (last 24h)', lines: overnight.length ? overnight : ['Nothing merged, reverted or decided by the agents in the last 24 hours.'] })
  }

  // ── Today: the growth loop's ten minutes for you (docs/growth-loop-prd.md) ──
  if (input.growth && input.ideas?.length) {
    sections.push({ id: 'today', role: 'Today', skill: 'growth loop', title: 'Your ten minutes, money first', lines: todayLines(input.ideas, input.growth, input.openPrsAll, now) })
  }

  // ── Inbox: every open PR waiting for you, so none get lost ──────────────────
  if (input.openPrsAll !== undefined) {
    sections.push({ id: 'inbox', role: 'Your review queue', skill: 'open PRs across your repos', title: 'Waiting for you, oldest first', lines: inboxLines(input.openPrsAll, attempts, reviews, now, input.ownerLogin, heldReasons(entries)) })
  }

  // ── Next: what deserves your attention, and why ─────────────────────────────
  if (input.nextActions) {
    sections.push({ id: 'next', role: 'Chief of Staff', skill: 'RepoHQ decision states', title: 'What to do next', lines: nextActionLines(input.nextActions) })
  }

  // ── Ideas & revenue: the point of the whole system (docs/system-overview.md) ─────
  if (input.ideas?.length) {
    sections.push({ id: 'ideas', role: 'Founder', skill: 'idea pipeline (gstack idea review → demand test → build)', title: 'Ideas, demand and revenue', lines: ideaLines(input.ideas, input.now) })
  }

  // ── Growth: the focus products' funnels and distribution ────────────────────
  const growth = input.growth && input.ideas?.length ? growthLines(input.ideas, input.growth) : []
  if (growth.length) sections.push({ id: 'growth', role: 'Growth', skill: 'growth loop (docs/growth-loop-prd.md)', title: 'Focus products: funnel and distribution', lines: growth })

  // ── PM: what goes to the Architect next ─────────────────────────────────────
  const inTarget = openPrs.length >= input.prTarget.min
  sections.push({
    id: 'pm', role: 'Product Manager', skill: '/office-hours · /plan-ceo-review', title: 'Plan handed to the Architect',
    lines: [
      `${plural(openPrs.length, 'factory PR')} open (overnight target ${input.prTarget.min}–${input.prTarget.max})${inTarget ? '' : ' — below target'}.`,
      todo.length === 0
        // Not "every repo is green": red checks and advisories can remain as dead ends (QA lists them).
        ? 'Nothing left the factory can do: every open problem has a PR waiting for you or hit a dead end (see QA). Next lever: fix a dead end by hand, or add repos to the allowlist.'
        : `Next up (${plural(todo.length, 'task')}, highest value first):`,
      ...todo.slice(0, 8).map((t, i) => `${i + 1}. ${short(t.repo)} — ${t.kind === 'red-ci' && input.capabilities?.['red-ci'] !== 'pr' ? 'investigate red CI (report only, no PR)' : KIND_LABEL[t.kind] ?? t.kind}`),
      ...(todo.length > 8 ? [`…and ${todo.length - 8} more.`] : []),
      ...queueLines(ranked),
      ...stale.map(s => `${short(s.repo)}: ${plural(s.botPrs!.stale.length, 'bot PR')} unreviewed for 7+ days — no new factory PRs there until you review or close ${s.botPrs!.stale.length === 1 ? 'it' : 'them'}: ${s.botPrs!.stale.map(p => p.url).join(' ')}`),
    ],
  })

  // ── Architect: routing + model pool ─────────────────────────────────────────
  const tiers: ModelTier[] = ['M0', 'M1', 'MC', 'M2']
  const tierLine = (t: ModelTier) => {
    const as = last7.filter(a => a.tier === t && a.outcome !== 'rate_limited' && a.harness !== 'npm-audit-fix' && a.harness !== 'lint-autofix')
    const v = as.filter(a => a.outcome === 'verified').length
    return as.length ? `${t}: ${v}/${as.length} verified` : null
  }
  const poolLine = ['free-agent', 'free-agent-b', 'free-agent-c'].map(a => input.pool[a]).filter(Boolean).join(' → ')
  const escalations = last24.filter(a => a.outcome === 'failed').length
  sections.push({
    id: 'architect', role: 'Architect', skill: '/plan-eng-review', title: 'Routing and model decisions',
    lines: [
      `Model tier results, last 7 days (npm audit fix and lint autofix not counted): ${tiers.map(tierLine).filter(Boolean).join(' · ') || 'no attempts yet'}.`,
      `Free pool (in fallback order): ${poolLine || 'not configured'}.`,
      `Copilot builder: ${!input.copilot.enabled ? 'disabled'
        : input.copilot.quota?.percentRemaining === 0 ? `paused until ${input.copilot.quota.resetDate ?? 'the monthly reset'} (premium requests used up)`
        : `${input.copilot.model}, ${input.copilot.tasksToday}/${input.copilot.maxTasksPerDay} tasks today`}.`,
      `${plural(escalations, 'failed attempt')} in the last 24h (each one escalated to the next tier or was recorded as a dead end).`,
      // Erosion scorecard (factory/lib/erosion.ts): weekly, per repo, with the refactor to ask for when it keeps getting worse.
      ...erosionLines(entries, input.repos),
    ],
  })

  // ── Builder: what shipped ───────────────────────────────────────────────────
  const held = last24.filter(a => a.reported && a.outcome === 'verified')
  sections.push({
    id: 'builder', role: 'Builder', skill: '/ship', title: 'Draft PRs opened (last 24h)',
    lines: [...(newPrs.length === 0
      ? ['No new PRs in the last 24 hours.']
      : newPrs.map(a => {
        const state = resolutions.get(a.id)?.outcome
        const tag = state === 'merged' ? ' (merged)' : state === 'rejected' ? ' (closed)' : ''
        const flag = a.adversary && a.adversary.verdict !== 'PASS' ? ` [reviewer: ${a.adversary.verdict}]` : ''
        return `${short(a.repo)}: ${KIND_LABEL[a.kind] ?? a.kind}${tag}${flag} — ${a.tier} · ${a.harness === 'npm-audit-fix' ? 'npm audit fix' : a.harness === 'lint-autofix' ? 'lint autofix' : a.model} · ${Math.round(a.durationMs / 60000)} min — ${a.prUrl}`
      })),
    ...(held.length ? [`Held back (capability at stage "report", verified, no PR): ${held.map(a => `${short(a.repo)} ${a.kind}`).join(', ')} — patches in ~/.repohq-factory/logs/${held[0].runId}/.`] : []),
    ],
  })

  // ── QA: checks + judge ──────────────────────────────────────────────────────
  const mark = (v: boolean | null | undefined) => (v === undefined ? '–' : v ? '✓' : '✗')
  const rejections = last24.filter(a => a.outcome === 'failed')
  sections.push({
    id: 'qa', role: 'QA Lead', skill: '/qa', title: 'Checks and verification',
    lines: [
      'Latest scan per repo (typecheck / lint / test):',
      ...scans.map(s => `${short(s.repo)}: ${s.checks.install === false ? 'install failed' : `${mark(s.checks.typecheck)} ${mark(s.checks.lint)} ${mark(s.checks.test)}`}`),
      ...scans.filter(s => s.envFailures?.length).map(s => `${short(s.repo)}: the ${s.envFailures!.join(' and ')} check${s.envFailures!.length > 1 ? 's need' : ' needs'} secrets or network the factory doesn't have — not a code task; run it in CI with keys.`),
      ...rejectionLines(rejections),
      ...smokeLines(entries.filter((e): e is SmokeEntry => e.type === 'smoke' && since(e.at, now, DAY))),
      // Changes the judge passed that turned out wrong, each with the command that makes it a judge test case.
      ...evalCandidateLines(evalCandidates(entries, input.judgeFixtures ?? [], now)),
    ],
  })

  // ── Reviewer: Copilot code review, or the local stack's gstack /review when Copilot can't ─────
  const reviewed = openPrs.filter(a => reviews.has(a.id))
  const byLocal = reviewed.filter(a => reviews.get(a.id)!.reviewer === 'local').length
  const waiting = openPrs.filter(a => a.reviewRequested && !reviews.has(a.id))
  sections.push({
    id: 'reviewer', role: 'Reviewer', skill: '/review (GitHub Copilot code review; gstack /review on the local stack as fallback)', title: 'Independent review of open PRs',
    lines: [
      `${reviewed.length - byLocal} reviewed by Copilot, ${byLocal} by the local reviewer, ${waiting.length} waiting, ${openPrs.length - reviewed.length - waiting.length} not reviewed.`,
      ...reviewed.map(a => {
        const r = reviews.get(a.id)!
        const what = r.reviewer === 'local'
          ? (r.comments === 0 ? 'local review: no findings' : `local review: ${plural(r.comments, 'finding')}`)
          : (r.comments === 0 ? 'no line comments' : plural(r.comments, 'line comment'))
        return `${short(a.repo)} ${a.kind}: ${what} — ${a.prUrl}`
      }),
      input.copilot.quota?.percentRemaining === 0
        ? `Copilot reviews: paused until ${input.copilot.quota.resetDate ?? 'the monthly reset'} (premium requests used up); the local reviewer covers new PRs.`
        : `Copilot reviews today: ${input.copilot.reviewsToday}/${input.copilot.maxReviewsPerDay}.`,
    ],
  })

  // ── Security ────────────────────────────────────────────────────────────────
  const audited = scans.filter(s => s.audit)
  const risky = audited.filter(s => (s.audit!.critical + s.audit!.high) > 0)
  const alertSignals = [...signals.values()]
  const disabled = alertSignals.filter(s => s.alerts.status === 'disabled')
  const alerting = alertSignals.filter(s => s.alerts.status === 'ok' && s.alerts.critical + s.alerts.high > 0)
  sections.push({
    id: 'security', role: 'Security Officer', skill: '/cso', title: 'Dependencies and data policy',
    lines: [
      audited.length === 0
        ? 'No npm audits recorded yet (runs on the next scan of each npm repo).'
        : `${risky.length} of ${audited.length} audited repos have high/critical advisories:`,
      ...risky.map(s => `${short(s.repo)}: ${s.audit!.critical} critical, ${s.audit!.high} high, ${s.audit!.moderate} moderate`),
      ...alerting.map(s => `${short(s.repo)}: Dependabot ${s.alerts.critical} critical, ${s.alerts.high} high open (${s.alerts.npmFixable} npm-fixable)`),
      ...(disabled.length ? [`Dependabot alerts are disabled on ${disabled.length} of ${alertSignals.length} repos (${disabled.map(s => short(s.repo)).join(', ')}): enable them in each repo's Settings → Code security so this sensor has data.`] : []),
      input.autonomy?.merge
        ? `Policy in force: private repos never go to free-cloud models; the factory merges its own PRs only when every check is green and nothing objected${input.autonomy.revert ? ', reverts a merge that turns the base branch red' : ''}, leaves PRs touching ${input.autonomy.protectedPaths.join(', ')} to you, and never force-pushes or deletes.`
        : 'Policy in force: private repos never go to free-cloud models; the factory never merges, force-pushes or deletes.',
    ],
  })

  // ── Ops ─────────────────────────────────────────────────────────────────────
  const failedCycles = input.cycles.filter(c => c.exit !== 0)
  const red = [...signals.values()].filter(s => s.redCi?.length)
  const investigations = new Map<string, AttemptEntry>()
  for (const a of attempts.filter(x => x.kind === 'red-ci' && x.findings)) if (!investigations.get(a.repo) || a.at > investigations.get(a.repo)!.at) investigations.set(a.repo, a)
  const oracles = entries.filter((e): e is CiOracleEntry => e.type === 'ci_oracle' && since(e.at, now, 7 * DAY))
  const health = input.systemHealth ? systemHealthLines(input.systemHealth, now) : null
  const pre = preflightLines(input.preflight ?? [])
  sections.push({
    id: 'ops', role: 'Ops / SRE', skill: '/canary', title: 'Stack health and budgets',
    lines: [
      ...systemEventLines(input.systemEvents, agedKeys),
      ...pre.lines,
      ...(health?.lines ?? []),
      `LiteLLM gateway: ${input.liteLLMUp ? 'up' : 'DOWN'}.`,
      `Cycles in the last 24h: ${input.cycles.length}${failedCycles.length ? ` (${failedCycles.length} failed)` : ''}.`,
      `OpenRouter free quota: ${input.openRouterQuota ? `${input.openRouterQuota.remaining}/${input.openRouterQuota.limit} left today` : 'unknown'} (one pool member of three).`,
      ...(input.copilot.quota
        ? [input.copilot.quota.percentRemaining > 0
          ? `Copilot premium requests: ${Math.round(input.copilot.quota.percentRemaining)}% left this month.`
          : `Copilot premium requests used up — builder and reviews paused until ${input.copilot.quota.resetDate ?? 'the monthly reset'}.`]
        : []),
      `Paid spend this month: $${input.monthToDateUsd.toFixed(2)} of $${input.monthlyBudgetUsd} budget (scheduled cycles always run at $0).`,
      readinessLine(nightShiftReadiness(entries)),
      red.length ? `Red CI on ${red.length === 1 ? '1 base branch' : `${red.length} base branches`}:` : 'CI is green on every sensed base branch.',
      ...red.map(s => {
        const inv = investigations.get(s.repo)
        const cause = inv?.findings?.split('\n').slice(1).find(l => l.trim() && !l.startsWith('#'))?.trim()
        return `${short(s.repo)} (${s.base}): ${s.redCi!.map(r => r.workflow).join(', ')}${cause ? ` — root cause: ${clip(cause, 300)}` : ''}`
      }),
      ...oracles.map(o => `red-ci PR: "${o.workflow}" ${o.passed ? 'passes' : 'still fails'} on the PR.`),
    ],
  })

  // ── Retro ───────────────────────────────────────────────────────────────────
  const counted = last7.filter(a => a.outcome !== 'rate_limited')
  const verified = counted.filter(a => a.outcome === 'verified')
  const merged = counted.filter(a => resolutions.get(a.id)?.outcome === 'merged')
  const rejected = counted.filter(a => resolutions.get(a.id)?.outcome === 'rejected')
  const paid = verified.filter(a => a.tier === 'M2').length
  const kpis = computeFactoryKpis(toJobRecords(entries), now, { approvalsNeeded: entries.filter(e => e.type === 'approval_needed' && since(e.at, now, 30 * DAY)).length })
  sections.push({
    id: 'retro', role: 'Engineering Manager', skill: '/retro', title: 'Last 7 days',
    lines: [
      `${kpiHeadline(kpis)} (30 days).`,
      ...(() => {
        const t = kpiTrend(toJobRecords(entries), now)
        return t.direction ? [`Trend (last 15 nights vs the 15 before): ${t.direction} — yield ${t.previous.overnightYield?.toFixed(1)} → ${t.recent.overnightYield?.toFixed(1)}/night.`] : []
      })(),
      kpis.ratedPrs > 0
        ? `PR value (scored from outcomes on main): ${kpis.avgValue!.toFixed(1)}/5 over ${plural(kpis.ratedPrs, 'merged PR')}; ${kpis.usefulPrs} useful (value ≥ 2)${kpis.usefulPerNight !== null ? `, ${kpis.usefulPerNight.toFixed(2)} useful PRs/night` : ''}.`
        : 'PR value: none scored yet — merged PRs are scored from their outcome on main a day after merging (a value:N label overrides).',
      ...(kpis.reviewHoursMedian !== null ? [`Review load: median ${kpis.reviewHoursMedian.toFixed(1)}h from PR to your decision; ${kpis.humanEditedPrs} merged PR(s) needed your edits.`] : []),
      `${plural(counted.length, 'attempt')}, ${verified.length} verified, ${merged.length} merged, ${rejected.length} closed without merging.`,
      verified.length ? `${Math.round(((verified.length - paid) / verified.length) * 100)}% of verified fixes cost $0 at the margin.` : 'No verified fixes yet this week.',
      merged.length + rejected.length > 0
        ? `Merge rate: ${Math.round((merged.length / (merged.length + rejected.length)) * 100)}% — every merge or close trains the router.`
        : 'Merge or close the open PRs: that is how the router learns which tier to trust.',
    ],
  })

  // ── Director: promotion ladder ──────────────────────────────────────────────
  if (input.capabilities) {
    const status = ladderStatus(input.capabilities, entries, now)
    const ready = status.filter(c => c.advice !== 'hold')
    sections.push({
      id: 'ladder', role: 'Director', skill: 'promotion ladder', title: 'What each capability may do (observe → report → pr)',
      lines: [
        ...(ready.length ? ready.map(c => `${c.advice === 'promote' ? '⬆' : '⬇'} ${c.capability} (${c.stage}): ${c.next}.`) : ['No promotions or demotions suggested.']),
        ...status.map(c => `${c.capability}: ${c.stage} — ${c.evidence}${c.advice === 'hold' ? `; ${c.next}` : ''}.`),
        'Stages change only when you edit "capabilities" in factory/factory.config.json.',
      ],
    })
  }

  // Money first (2026-12-21): the first sale, your decisions, your ten minutes and the funnel lead; what the
  // agents did and the per-role engineering updates follow in their old order.
  const LEAD: RoleId[] = ['sale', 'decide', 'today', 'growth']
  sections.sort((a, b) => (LEAD.indexOf(a.id) + 1 || LEAD.length + 1) - (LEAD.indexOf(b.id) + 1 || LEAD.length + 1))

  for (const s of sections) {
    const h = input.headlines?.[s.id]
    if (h) s.lines.unshift(`“${h}”`)
  }

  const day = now.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })
  const toReview = input.openPrsAll ? input.openPrsAll.length : openPrs.length
  const decisions = aged?.decide.length ? ` · ${plural(aged.decide.length, 'decision')}` : ''
  const subject = `${health?.alarm || pre.alarm ? '⚠ ' : ''}RepoHQ factory · ${day}${decisions} · ${plural(toReview, 'PR')} to review · ${plural(kpis.lastNightPrs, 'new PR')} last night`
  return { subject, sections, text: renderText(subject, sections), html: renderHtml(subject, sections) }
}

/**
 * What the agents did on their own in the last day (autonomy, the owner's call on 2026-10-12): the
 * factory's and the idea pipeline's merges and reverts, a main branch still red after a revert, judged
 * growth experiments and growth PRs closed for failing. PRs left for the owner are in the review queue.
 */
export function overnightLines(entries: LedgerEntry[], ideas: IdeaState[], now: Date): string[] {
  const recent = (iso?: string | null) => !!iso && since(iso, now, DAY)
  const attempts = new Map(entries.filter(isAttempt).map(a => [a.id, a]))
  const name = (a?: AttemptEntry) => (a?.prUrl ? `${short(a.repo)}#${a.prUrl.split('/').pop()}` : 'a factory PR')
  const what = (a?: AttemptEntry) => (a ? KIND_LABEL[a.kind] ?? a.kind : '')
  const title = (t: string) => t.split(' — ')[0]!.slice(0, 40)
  const post = entries.filter((e): e is PostmergeEntry => e.type === 'postmerge')
  const reverted = new Set(post.filter(e => !e.passed && !e.revert).map(e => e.attemptId))
  const merges = [
    ...entries.filter((e): e is AutomergeEntry => e.type === 'automerge' && e.action === 'merged' && recent(e.at)).map(e => {
      const a = attempts.get(e.attemptId)
      return `Merged ${name(a)} · ${what(a)}: ${e.reason}${reverted.has(e.attemptId) ? ' (reverted since, below)' : ''} — ${a?.prUrl ?? ''}`
    }),
    ...ideas.filter(i => i.build?.mergedBy === 'agent' && recent(i.build.mergedAt))
      .map(i => `Merged ${title(i.title)} · ${buildName(i.build!)}${i.build!.reverted ? ' (reverted since, below)' : ''} — ${i.build!.prUrl ?? ''}`),
  ]
  const reverts = [
    ...post.filter(e => !e.passed && !e.revert && recent(e.at)).map(e => {
      const a = attempts.get(e.attemptId)
      return e.revertError
        ? `${name(a)} broke its base branch (${e.reason}) and wasn't reverted (${e.revertError}): needs you — ${e.revertUrl ?? a?.prUrl ?? ''}`
        : `Reverted ${name(a)}: ${e.reason} — ${e.revertUrl ?? ''}`
    }),
    ...post.filter(e => e.revert && !e.passed && recent(e.at)).map(e => `${name(attempts.get(e.attemptId))}: ${e.reason}. Needs you.`),
    ...ideas.filter(i => recent(i.build?.reverted?.at)).map(i => `Reverted ${title(i.title)} · ${buildName(i.build!)}: ${i.build!.reverted!.reason ?? 'its live site broke'} — ${i.build!.reverted!.url ?? ''}`),
  ]
  const experiments = ideas.flatMap(i => (i.growth?.experiments ?? []).flatMap(e => {
    if (e.status === 'decided' && recent(e.decidedAt)) return [`Experiment judged · ${title(i.title)}: ${experimentLine(e)}${e.reverted?.url ? ` — reverted: ${e.reverted.url}` : ''}`]
    if (e.status === 'abandoned' && e.failed && e.prUrl && recent(e.updatedAt)) return [`Closed ${title(i.title)}'s growth PR (${e.reason ?? 'its checks failed'}); the mission is tried again the next day — ${e.prUrl}`]
    return []
  }))
  if (!merges.length && !reverts.length && !experiments.length) return []
  return [
    `${plural(merges.length, 'PR')} merged by the agents, ${reverts.length} reverted, ${plural(experiments.length, 'experiment')} judged or closed.`,
    ...merges, ...reverts, ...experiments,
  ]
}

/** The autonomy gate's latest reason for holding each factory PR it left for the owner. */
export function heldReasons(entries: LedgerEntry[]): Map<string, string> {
  return new Map(entries.filter((e): e is AutomergeEntry => e.type === 'automerge' && e.action === 'held').map(e => [e.attemptId, e.reason]))
}

/** One line per open PR, oldest first; factory PRs carry what they fix, the reviewer's verdict, and why the factory didn't merge it. */
export function inboxLines(
  prs: OpenPr[] | null, attempts: AttemptEntry[], reviews: Map<string, ReviewEntry>, now: Date, ownerLogin?: string | null, held?: Map<string, string>,
): string[] {
  if (prs === null) return ['Could not list open PRs (gh search failed) — check `gh auth status`.']
  if (prs.length === 0) return ['No open PRs anywhere. Inbox zero.']
  const byUrl = new Map(attempts.filter(a => a.prUrl).map(a => [a.prUrl!, a]))
  const sorted = sortForReview(prs)
  const aging = sorted.filter(p => prAgeDays(p, now) >= AGING_PR_DAYS).length
  const lines = sorted.slice(0, 25).map(p => {
    const a = byUrl.get(p.url)
    const src = prSource(p, { ownerLogin, factoryUrls: new Set(byUrl.keys()) })
    const age = prAgeDays(p, now)
    const r = a ? reviews.get(a.id) : undefined
    const what = a ? `${KIND_LABEL[a.kind] ?? a.kind} (${a.tier})` : p.title.slice(0, 80)
    const notes = [
      ...(a && held?.get(a.id) ? [`not merged: ${held.get(a.id)}`] : []),
      ...(a?.adversary && a.adversary.verdict !== 'PASS' ? [`reviewer: ${a.adversary.verdict}`] : []),
      ...(r ? [r.comments === 0 ? 'review clean' : plural(r.comments, 'review comment')] : []),
      ...(p.isDraft ? ['draft'] : []),
      // An unreviewed bot PR blocks new factory work on its repo after STALE_PR_DAYS (blockOnStaleBotPrs).
      ...(src === 'factory' && age >= STALE_PR_DAYS ? ['repo paused for new factory PRs until this is merged or closed'] : []),
      ...(src === 'factory' && age >= STALE_PR_DAYS - 2 && age < STALE_PR_DAYS ? [`repo pauses for new factory PRs in ${STALE_PR_DAYS - age}d`] : []),
      ...(prValueFromLabels(p.labels) !== null ? [`value:${prValueFromLabels(p.labels)}`] : []),
    ]
    return `${age >= AGING_PR_DAYS ? '⚠ ' : ''}${short(p.repo)}#${p.number} · ${age}d · ${PR_SOURCE_LABEL[src]} · ${what}${notes.length ? ` [${notes.join(', ')}]` : ''} — ${p.url}`
  })
  return [
    `${plural(prs.length, 'open PR')}${aging ? `, ${aging} open ${AGING_PR_DAYS}+ days (⚠)` : ''}. Merge or close each.`,
    ...lines,
    ...(prs.length > 25 ? [`…and ${prs.length - 25} more.`] : []),
  ]
}

function renderText(subject: string, sections: RoleSection[]): string {
  return [subject, '', ...sections.flatMap(s => [`${s.role.toUpperCase()} (${s.skill}) — ${s.title}`, ...s.lines.map(l => `  ${l}`), ''])].join('\n')
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const linkify = (s: string) => esc(s).replace(/https:\/\/github\.com\/\S+\/pull\/\d+/g, u => `<a href="${u}">${u.replace('https://github.com/', '')}</a>`)

function renderHtml(subject: string, sections: RoleSection[]): string {
  const body = sections.map(s => `
    <tr><td style="padding:16px 0 4px;border-top:1px solid #e5e7eb">
      <div style="font:600 15px system-ui,sans-serif;color:#111827">${esc(s.role)} <span style="font-weight:400;color:#6b7280">· ${esc(s.skill)}</span></div>
      <div style="font:13px system-ui,sans-serif;color:#4b5563;margin:2px 0 6px">${esc(s.title)}</div>
      ${s.lines.map(l => `<div style="font:14px/1.5 system-ui,sans-serif;color:#1f2937">${linkify(l)}</div>`).join('')}
    </td></tr>`).join('')
  return `<!doctype html><html><body style="margin:0;background:#f9fafb"><table role="presentation" style="max-width:640px;margin:0 auto;padding:24px;background:#fff">
    <tr><td><div style="font:700 18px system-ui,sans-serif;color:#111827">${esc(subject)}</div>
    <div style="font:13px system-ui,sans-serif;color:#6b7280">One update per role, from the factory's own records.</div></td></tr>${body}
  </table></body></html>`
}

/**
 * A cycle's log file: `cycle-20261006-160505.log` from the launchd calendar, or
 * `cycle-20261007T050500-bfaceaca.log` from the Agent HQ worker (Phase 81).
 */
export function isCycleLog(fileName: string): boolean {
  return /^cycle-(\d{8}-\d{6}|\d{8}T\d{6}-[0-9a-f]{8})\.log$/.test(fileName)
}

/** Start and exit code from a cycle log; the worker's header adds ` run <id>` before the closing `===`. */
export function cycleLogEntry(text: string): { at: string; exit: number | null } | null {
  const at = /=== cycle (\S+)(?: run \S+)? ===/.exec(text)?.[1]
  if (!at || Number.isNaN(Date.parse(at))) return null
  const exit = /=== exit (\d+) ===/.exec(text)?.[1]
  return { at, exit: exit === undefined ? null : Number(exit) }
}

/** Why a `himalaya message send` failed, never empty: a timeout or a silent exit used to log nothing. */
export function emailFailureReason(r: { code: number | null; output: string; timedOut: boolean }): string {
  if (r.timedOut) return 'no answer from Gmail within 60 s (no network?)'
  const tail = r.output.trim().split('\n').map(l => l.trim()).filter(Boolean).slice(-2).join(' | ')
  return tail || `himalaya exited ${r.code ?? 'without a code'} with no output`
}

/** RFC 5322 multipart/alternative message for `himalaya message send`. */
export function toMime(report: MorningReport, from: string, to: string, now: Date): string {
  const boundary = `repohq-${now.getTime().toString(36)}`
  const subject = /^[\x20-\x7e]*$/.test(report.subject) ? report.subject : `=?UTF-8?B?${Buffer.from(report.subject).toString('base64')}?=`
  const b64 = (s: string) => Buffer.from(s).toString('base64').replace(/.{76}/g, '$&\r\n')
  return [
    `From: RepoHQ Factory <${from}>`, `To: ${to}`, `Subject: ${subject}`, `Date: ${now.toUTCString()}`,
    'MIME-Version: 1.0', `Content-Type: multipart/alternative; boundary="${boundary}"`, '',
    `--${boundary}`, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64(report.text),
    `--${boundary}`, 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64(report.html),
    `--${boundary}--`, '',
  ].join('\r\n')
}
