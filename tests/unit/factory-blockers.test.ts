/**
 * Blockers that age out (factory/lib/blockers.ts), the report ranked by the first sale, the retired Vercel check
 * and the worker's one-heavy-job gate (2026-12-21).
 */
import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DECIDE_AFTER_DAYS, PARK_AFTER_ASKED_DAYS, ageBlockers, decisionLines, emptyBlockerState, readBlockerState, writeBlockerState, type Blocker } from '../../factory/lib/blockers'
import { buildMorningReport, reportBlockers, systemEventLines, type ReportInput } from '../../factory/lib/report'
import { firstSaleLines, type GrowthInput } from '../../factory/context/growth'
import type { IdeaState } from '../../factory/context/ideas'
import { vercelEvents } from '../../factory/system/collector'
import { retiredFingerprint } from '../../factory/system/events'
import { MEDIA_MARKER_MAX_MS, gateFor, mediaBusyOf, type HostState } from '../../factory/lib/worker-policy'

const NOW = new Date('2026-12-21T14:45:00Z') // a Monday
const daysAgo = (d: number, from = NOW) => new Date(from.getTime() - d * 86_400_000).toISOString()
const later = (d: number) => new Date(NOW.getTime() + d * 86_400_000)
const sys = (key: string, detail = 'down', since?: string): Blocker => ({ key, kind: 'system', label: key, detail, since })

describe('ageBlockers', () => {
  it('news for three days, then a decision, then parked after eleven mornings of asking', () => {
    const b = [sys('ai-stack:litellm:probe')]
    let { aged, state } = ageBlockers(b, emptyBlockerState(), NOW)
    expect(aged.fresh.map(x => [x.key, x.days])).toEqual([['ai-stack:litellm:probe', 0]])
    ;({ aged, state } = ageBlockers(b, state, later(DECIDE_AFTER_DAYS - 1)))
    expect(aged.fresh).toHaveLength(1)
    ;({ aged, state } = ageBlockers(b, state, later(DECIDE_AFTER_DAYS)))
    expect(aged.decide.map(x => x.days)).toEqual([3])
    ;({ aged, state } = ageBlockers(b, state, later(DECIDE_AFTER_DAYS + PARK_AFTER_ASKED_DAYS - 1)))
    expect(aged.decide).toHaveLength(1)
    ;({ aged, state } = ageBlockers(b, state, later(DECIDE_AFTER_DAYS + PARK_AFTER_ASKED_DAYS)))
    expect([aged.decide.length, aged.parked.map(x => x.days)]).toEqual([0, [14]])
  })

  it('something already old on day one is asked first, not parked unseen', () => {
    const pr: Blocker = { key: 'pr:o/tiebreak#29', kind: 'pr', label: 'tiebreak#29', detail: 'Go live', since: daysAgo(35), url: 'https://github.com/o/tiebreak/pull/29' }
    const first = ageBlockers([pr], emptyBlockerState(), NOW)
    expect(first.aged.decide.map(x => x.days)).toEqual([35])
    expect(ageBlockers([pr], first.state, later(PARK_AFTER_ASKED_DAYS)).aged.parked).toHaveLength(1)
  })

  it('a dropped blocker is hidden; once it recovers the drop is forgotten, and a new failure is news', () => {
    const b = [sys('vercel:open-travel:deploy', 'ERROR', daysAgo(9))]
    const state = { ...emptyBlockerState(), dropped: { 'vercel:open-travel:deploy': { at: daysAgo(1) } } }
    const hidden = ageBlockers(b, state, NOW)
    expect([hidden.aged.decide.length, hidden.aged.dropped.length]).toEqual([0, 1])
    const recovered = ageBlockers([], hidden.state, NOW)
    expect(recovered.state).toEqual(emptyBlockerState())
    expect(ageBlockers([sys('vercel:open-travel:deploy')], recovered.state, NOW).aged.fresh).toHaveLength(1)
  })

  it('decisions that name the focus product come first, then the oldest', () => {
    const b = [sys('github:workflow:cron', 'disabled', daysAgo(20)), sys('vercel:botchelor:errors', 'botchelor: 3 server errors', daysAgo(4)), sys('ai-stack:docker:probe', 'not running', daysAgo(6))]
    expect(ageBlockers(b, emptyBlockerState(), NOW, ['botchelor']).aged.decide.map(x => x.key))
      .toEqual(['vercel:botchelor:errors', 'github:workflow:cron', 'ai-stack:docker:probe'])
  })

  it('the state file round-trips, and a missing or broken one is empty', () => {
    const home = mkdtempSync(path.join(tmpdir(), 'blockers-'))
    expect(readBlockerState(home)).toEqual(emptyBlockerState())
    const { state } = ageBlockers([sys('a:b:c', 'x', daysAgo(5))], emptyBlockerState(), NOW)
    writeBlockerState(home, state)
    expect(readBlockerState(home)).toEqual(state)
  })
})

describe('decisionLines', () => {
  const { aged } = ageBlockers([
    { key: 'pr:o/tiebreak#29', kind: 'pr', label: 'tiebreak#29', detail: 'Go live', since: daysAgo(35), url: 'https://github.com/o/tiebreak/pull/29' },
    sys('ai-stack:cc-bridge:send', "couldn't forward to ember", daysAgo(4)),
    { key: 'preflight:disk', kind: 'preflight', label: 'preflight disk', detail: '9 GB free', decision: 'free space', since: daysAgo(5) },
  ], emptyBlockerState(), NOW)

  it('one numbered line each: what it is, how long, and the decision or the command that drops it', () => {
    const lines = decisionLines(aged, NOW)
    expect(lines[0]).toBe('1. tiebreak#29 · open 35d · Go live → merge or close it: https://github.com/o/tiebreak/pull/29')
    expect(lines[1]).toBe('2. preflight disk · failing 5d · 9 GB free → free space. Drop: npm run factory:blocker -- drop "preflight:disk"')
    expect(lines[2]).toBe('3. ai-stack:cc-bridge:send · failing 4d · couldn\'t forward to ember → fix it, or stop watching it. Drop: npm run factory:blocker -- drop "ai-stack:cc-bridge:send"')
  })

  it('parked blockers are named on Mondays and only counted on other days', () => {
    const parked = { fresh: [], decide: [], dropped: [], parked: aged.decide.slice(0, 2) }
    expect(decisionLines(parked, NOW)).toEqual([expect.stringMatching(/^Parked after 11 mornings without a decision \(listed Mondays\): tiebreak#29 \(open 35d\); preflight disk \(failing 5d\)\./)])
    expect(decisionLines(parked, later(1))).toEqual(['2 older items parked after 11 mornings without a decision (listed Mondays; npm run factory:blocker -- list).'])
  })
})

describe('the morning report, ranked by the first sale', () => {
  const botchelor: IdeaState = {
    slug: 'botchelor', title: 'Botchelor — a blind-date show', stage: 'live',
    launch: { done: 5, total: 7, steps: [], next: { id: 'payments', label: 'Take payments (CCBill)', owner: 'david' } } as IdeaState['launch'],
    funnel: { d7: { visit: 61, activate: 4, checkout: 0 }, prev7: { visit: 40 } } as IdeaState['funnel'],
  }
  const growth: GrowthInput = { focus: ['botchelor'], minVisitorsPerWeek: 50, holdNewBuilds: true, kits: {}, logs: {} }
  const base: ReportInput = {
    now: NOW, entries: [], repos: ['o/app'], pool: {}, liteLLMUp: true, openRouterQuota: null,
    copilot: { enabled: true, model: 'gpt-5-mini', tasksToday: 0, maxTasksPerDay: 6, reviewsToday: 0, maxReviewsPerDay: 8 },
    prTarget: { min: 3, max: 8 }, monthToDateUsd: 0, monthlyBudgetUsd: 0, cycles: [],
    ideas: [botchelor], growth,
    systemEvents: { hours: 24, counts: [], failingNow: [
      { fingerprint: 'vercel:botchelor:errors', message: 'botchelor: 3 server errors in the last hour', ts: NOW.toISOString(), since: daysAgo(4) },
      { fingerprint: 'ai-stack:docker:probe', message: 'Docker is not running', ts: NOW.toISOString(), since: daysAgo(1) },
    ] },
    preflight: [{ name: 'disk', ok: false, detail: '9 GB free', fix: 'free space' }, { name: 'Docker', ok: true, detail: '' }],
    openPrsAll: [{ repo: 'o/tiebreak', number: 29, title: 'Go live', url: 'https://github.com/o/tiebreak/pull/29', author: 'bot', createdAt: new Date(daysAgo(35)), isDraft: false, labels: [] },
      { repo: 'o/app', number: 2, title: 'new', url: 'https://github.com/o/app/pull/2', author: 'bot', createdAt: new Date(daysAgo(1)), isDraft: false, labels: [] }],
  }

  it('reportBlockers: failing events, failed preflight checks and PRs past their review age', () => {
    expect(reportBlockers(base).map(b => b.key)).toEqual(['vercel:botchelor:errors', 'ai-stack:docker:probe', 'preflight:disk', 'pr:o/tiebreak#29'])
  })

  it('opens with the first sale and the decisions; the old sections follow in their old order', () => {
    const { aged } = ageBlockers(reportBlockers(base), emptyBlockerState(), NOW, growth.focus)
    const r = buildMorningReport({ ...base, blockers: aged })
    expect(r.sections.map(s => s.id).slice(0, 5)).toEqual(['sale', 'decide', 'today', 'growth', 'inbox'])
    expect(r.sections.find(s => s.id === 'sale')!.lines).toEqual([
      'Botchelor: 5 of 7 steps to its first sale done. Next: Take payments (CCBill) (yours: https://davids-macbook-pro.tail39508b.ts.net/ideas/botchelor).',
      'This week: 61 visitors this week (40 the week before), 4 activations, 0 Buy clicks.',
      'In the way (4d): vercel:botchelor:errors: botchelor: 3 server errors in the last hour',
    ])
    const decide = r.sections.find(s => s.id === 'decide')!.lines
    expect(decide[0]).toMatch(/^1\. vercel:botchelor:errors · failing 4d/)
    expect(decide[1]).toMatch(/^2\. tiebreak#29 · open 35d/)
    expect(r.subject).toMatch(/ · 2 decisions · /)
    // Ops lists only what's new; the aged failure is counted, not repeated.
    const ops = r.sections.find(s => s.id === 'ops')!.lines.join('\n')
    expect(ops).toContain('⚠ Failing now (1):')
    expect(ops).toContain('✗ ai-stack:docker:probe')
    expect(ops).not.toContain('✗ vercel:botchelor:errors')
    expect(ops).toContain('1 older failure not repeated here')
  })

  it('without blockers or a focus the report is as before', () => {
    const r = buildMorningReport({ ...base, ideas: undefined, growth: undefined })
    expect(r.sections.map(s => s.id)).not.toContain('sale')
    expect(r.sections.map(s => s.id)).not.toContain('decide')
    expect(systemEventLines(base.systemEvents)[0]).toBe('⚠ Failing now (2):')
    expect(systemEventLines({ hours: 24, counts: [], failingNow: base.systemEvents!.failingNow.slice(0, 1) }, new Set(['vercel:botchelor:errors']))[0]).toBe('Failing now: nothing new.')
  })

  it('firstSaleLines: a product that earns says so; no focus, no section', () => {
    expect(firstSaleLines([{ ...botchelor, revenue: { mrr: 40 } }], growth)[0]).toBe('Botchelor is earning: $40 a month.')
    expect(firstSaleLines([botchelor], { ...growth, focus: [] })).toEqual([])
    expect(firstSaleLines([{ ...botchelor, launch: undefined, funnel: undefined }], growth)).toEqual([
      'Botchelor: no road to revenue on record yet (the pipeline writes one after M1 merges).', 'No funnel yet: nothing has counted a visitor.'])
  })
})

describe('the retired Vercel deploy check', () => {
  it('a project that left Vercel reports nothing, and what it already reported is never failing', () => {
    const evs = vercelEvents([{ name: 'repohq-deploy', state: 'ERROR', inspectorUrl: 'https://vercel.com/x' }, { name: 'idea-pages', state: 'READY' }], NOW)
    expect(evs.map(e => e.component)).toEqual(['idea-pages'])
    expect(retiredFingerprint('vercel:repohq-deploy:deploy')).toBe(true)
    expect(retiredFingerprint('vercel:idea-pages:deploy')).toBe(false)
    expect(retiredFingerprint('vercel:repohq-deploy:errors')).toBe(false)
  })
})

describe('one heavy job at a time', () => {
  const host = (over: Partial<HostState> = {}): HostState => ({ pausedFile: false, onAc: true, requireAc: true, lockHolder: null, dockerUp: true, ...over })
  const t = NOW.getTime()

  it('reads media-gen\'s markers: rendering first, kind from the JSON, a stale marker ignored', () => {
    expect(mediaBusyOf([], t)).toBeNull()
    expect(mediaBusyOf([{ state: 'waiting', mtimeMs: t - 60_000, text: '{"kind":"video"}' }], t)).toBe('a video is waiting for memory on the Mac')
    expect(mediaBusyOf([{ state: 'waiting', mtimeMs: t, text: '{"kind":"video"}' }, { state: 'rendering', mtimeMs: t, text: 'not json' }], t)).toBe('an image or video is rendering on the Mac')
    expect(mediaBusyOf([{ state: 'rendering', mtimeMs: t - MEDIA_MARKER_MAX_MS - 1, text: '{"kind":"image"}' }], t)).toBeNull()
  })

  it('a cycle is skipped and a request waits while a media job needs the Mac; the report still runs', () => {
    const busy = host({ mediaBusy: 'an image is rendering on the Mac' })
    expect(gateFor('cycle', busy, true)).toEqual({ action: 'skip', reason: 'an image is rendering on the Mac (one heavy job at a time)' })
    expect(gateFor('request', busy)).toMatchObject({ action: 'wait', delayMs: 15 * 60_000 })
    expect(gateFor('report', busy)).toEqual({ action: 'run' })
  })
})
