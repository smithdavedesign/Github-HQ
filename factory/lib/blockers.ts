/**
 * Blockers that age out (2026-12-21). The morning report repeated the same red items for weeks (on Dec 20: a PR
 * open 35 days that paused its repo, a deploy check on a project nobody deploys any more), and a list that's always
 * red stops being read. Now a blocker is news for DECIDE_AFTER_DAYS, then it becomes one decision for the owner
 * at the top of the report (what to do, or the command that drops it), and once it has been asked on
 * PARK_AFTER_ASKED_DAYS mornings without a decision it leaves the daily report and is listed once a week.
 *
 * A blocker is anything the report shows as failing: a failing system event, a failed preflight check, an open PR
 * past its review age. Pure, apart from the two state helpers at the bottom. State (~/.repohq-factory/blockers.json):
 * when each blocker was first seen, when it was first put as a decision, and the ones the owner dropped. A blocker that recovers is forgotten, so the
 * same thing failing again later starts fresh.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const DECIDE_AFTER_DAYS = 3
/** Days a blocker is asked as a decision before it's parked. Counted from the first ask, not from when it broke:
 * something already 35 days old on the day this shipped still gets its days at the top. */
export const PARK_AFTER_ASKED_DAYS = 11
/** The day parked blockers are listed (0 = Sunday … 1 = Monday). */
export const PARKED_LIST_DAY = 1
const DAY = 86_400_000

export interface Blocker {
  /** Stable across days: a system event's fingerprint, `preflight:<name>`, `pr:<owner>/<repo>#<n>`. */
  key: string
  kind: 'system' | 'preflight' | 'pr'
  /** What it is, short: the fingerprint, the check's name, "tiebreak#29". */
  label: string
  /** What's wrong, as the report already says it. */
  detail: string
  /** When it started, when the source knows (a PR's creation, a failure's first event). */
  since?: string
  /** What deciding it means: "merge or close it", "start Docker Desktop". Defaults by kind. */
  decision?: string
  url?: string
}

export interface BlockerState {
  /** key → ISO time first seen. */
  seen: Record<string, string>
  /** key → ISO time it first appeared as a decision. */
  asked: Record<string, string>
  /** key → the owner's "stop showing me this" (factory/bin/blocker.ts). */
  dropped: Record<string, { at: string; reason?: string }>
}

export interface AgedBlocker extends Blocker { days: number }

export interface AgedBlockers {
  /** Under DECIDE_AFTER_DAYS: still news, shown where the report always showed it. */
  fresh: AgedBlocker[]
  /** One decision each, most relevant first. */
  decide: AgedBlocker[]
  /** Asked for PARK_AFTER_ASKED_DAYS with no decision: out of the daily report. */
  parked: AgedBlocker[]
  /** Hidden because the owner dropped them. */
  dropped: AgedBlocker[]
}

export const emptyBlockerState = (): BlockerState => ({ seen: {}, asked: {}, dropped: {} })

/**
 * Sorts today's blockers by age and updates the state. `focus`: the focus products' slugs (idea-factory
 * policy.growth.focus), most important first: a blocker that names one comes first among the decisions, since
 * the report is ranked by what moves the focus product toward its first sale.
 */
export function ageBlockers(current: Blocker[], state: BlockerState, now: Date, focus: string[] = []): { aged: AgedBlockers; state: BlockerState } {
  const keys = new Set(current.map(b => b.key))
  const seen: BlockerState['seen'] = {}
  const asked: BlockerState['asked'] = {}
  const aged: AgedBlockers = { fresh: [], decide: [], parked: [], dropped: [] }
  for (const b of current) {
    const known = [state.seen[b.key], b.since].filter((t): t is string => !!t && !Number.isNaN(Date.parse(t)))
    const first = known.length ? new Date(Math.min(...known.map(t => Date.parse(t)))).toISOString() : now.toISOString()
    seen[b.key] = first
    const item: AgedBlocker = { ...b, days: Math.max(0, Math.floor((now.getTime() - Date.parse(first)) / DAY)) }
    if (state.dropped[b.key]) { aged.dropped.push(item); continue }
    if (item.days < DECIDE_AFTER_DAYS) { aged.fresh.push(item); continue }
    asked[b.key] = state.asked?.[b.key] ?? now.toISOString()
    const askedDays = Math.floor((now.getTime() - Date.parse(asked[b.key]!)) / DAY)
    if (askedDays >= PARK_AFTER_ASKED_DAYS) aged.parked.push(item)
    else aged.decide.push(item)
  }
  const rank = (b: AgedBlocker) => {
    const text = `${b.key} ${b.label} ${b.detail}`.toLowerCase()
    const i = focus.findIndex(slug => text.includes(slug.toLowerCase()))
    return i < 0 ? focus.length : i
  }
  for (const list of [aged.decide, aged.parked]) list.sort((a, b) => rank(a) - rank(b) || b.days - a.days || a.key.localeCompare(b.key))
  // A recovered blocker is forgotten, and so is its drop: if it fails again, that's news.
  const dropped = Object.fromEntries(Object.entries(state.dropped).filter(([k]) => keys.has(k)))
  return { aged, state: { seen, asked, dropped } }
}

const DEFAULT_DECISION: Record<Blocker['kind'], string> = {
  pr: 'merge or close it',
  system: 'fix it, or stop watching it',
  preflight: 'fix it, or stop watching it',
}

const since = (b: AgedBlocker) => (b.kind === 'pr' ? `open ${b.days}d` : `failing ${b.days}d`)
const dropHint = (b: AgedBlocker) => (b.kind === 'pr' ? '' : ` Drop: npm run factory:blocker -- drop "${b.key}"`)

/** The "Decisions" section: one numbered line per aged blocker, then the parked ones (named on PARKED_LIST_DAY, counted otherwise). */
export function decisionLines(aged: AgedBlockers, now: Date): string[] {
  const lines = aged.decide.map((b, i) => {
    const decision = b.decision ?? DEFAULT_DECISION[b.kind]
    return `${i + 1}. ${b.label} · ${since(b)} · ${b.detail.slice(0, 200)} → ${decision}${b.url ? `: ${b.url}` : '.'}${dropHint(b)}`
  })
  if (aged.parked.length) {
    lines.push(now.getDay() === PARKED_LIST_DAY
      ? `Parked after ${PARK_AFTER_ASKED_DAYS} mornings without a decision (listed Mondays): ${aged.parked.map(b => `${b.label} (${since(b)})`).join('; ')}. Each still stands: fix it, or drop it with npm run factory:blocker -- drop "<key>".`
      : `${aged.parked.length} older item${aged.parked.length === 1 ? '' : 's'} parked after ${PARK_AFTER_ASKED_DAYS} mornings without a decision (listed Mondays; npm run factory:blocker -- list).`)
  }
  return lines
}

// ─── State file ─────────────────────────────────────────────────────────────

export const blockerStateFile = (home: string) => path.join(home, 'blockers.json')

export function readBlockerState(home: string): BlockerState {
  try {
    const raw = JSON.parse(readFileSync(blockerStateFile(home), 'utf8')) as Partial<BlockerState>
    return { seen: raw.seen ?? {}, asked: raw.asked ?? {}, dropped: raw.dropped ?? {} }
  } catch {
    return emptyBlockerState()
  }
}

export function writeBlockerState(home: string, state: BlockerState): void {
  if (!existsSync(home)) return
  writeFileSync(blockerStateFile(home), JSON.stringify(state, null, 1))
}
