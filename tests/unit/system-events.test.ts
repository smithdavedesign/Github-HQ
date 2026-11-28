import { describe, it, expect } from 'vitest'
import { mkdtempSync, appendFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fingerprint, normalizeEvent, redact, type SystemEvent } from '../../factory/system/events'
import { WATCHED_JOBS, HTTP_PROBES, probeUp, probeMessage, PRODUCT_HEALTH, NEON_SHIP_MS, neonDue, decideAlerts, slackPostEvent, vercelEvents, launchdEvents, mediaQueueEvent, modelRouterEvent, MEDIA_STUCK_MS, openClawCronEvents, probesToShip, productHealthEvents, providerEvents, backupEvent, CONTENT_REPORT_STALE_MS, WATCHED_BACKUPS, slackText, workflowEvents, REALERT_MS } from '../../factory/system/collector'
import { systemEventLines } from '../../factory/lib/report'

const e = (fp: string, status: SystemEvent['status'], ts: string, message = 'm'): SystemEvent => {
  const [system, component, event] = fp.split(':')
  return { ts, system: system!, component: component!, event: event!, status, level: status === 'fail' ? 'error' : 'info', message }
}

describe('event format', () => {
  it('normalizes any writer\'s line and rejects non-events', () => {
    const n = normalizeEvent({ ts: 1791700000000, system: 'idea-factory', component: 'pipeline', event: 'tick', status: 'fail', message: 'boom' })!
    expect(n).toMatchObject({ system: 'idea-factory', status: 'fail', level: 'error', message: 'boom' })
    expect(n.ts).toBe(new Date(1791700000000).toISOString())
    expect(normalizeEvent({ system: 'x' })).toBe(null)
    expect(normalizeEvent('nope')).toBe(null)
    expect(normalizeEvent({ system: 'weird', component: 'c', event: 'e' })!.system).toBe('other:weird')
    expect(normalizeEvent({ system: 'ai-stack', component: 'c', event: 'e', status: 'bogus' })!.status).toBe('info')
  })
  it('redacts secrets from messages and data before anything ships', () => {
    // Fake tokens, assembled at runtime so secret scanners don't flag the test itself.
    const msg = ['key sk-', 'abc123def456ghi Bearer abcdefghijklmnop xo', 'xb-1234567890-abc gh', 'p_abcdefghijklmnopqrstuvwxyz12 post', 'gres://u:p@h/db'].join('')
    expect(redact(msg)).not.toMatch(/sk-abc|abcdefghijklmnop|xoxb-|ghp_|postgres:\/\//)
    const n = normalizeEvent({ system: 'factory', component: 'c', event: 'e', data: { apiKey: 'plain', nested: { note: 'sk-zzzzzzzzzzzz' } } })!
    expect(n.data).toEqual({ apiKey: '[redacted]', nested: { note: '[redacted]' } })
  })
  it('fingerprints group repeats of the same thing', () => {
    expect(fingerprint({ system: 'ai-stack', component: 'litellm', event: 'probe' })).toBe('ai-stack:litellm:probe')
  })
})

describe('probes', () => {
  const now = new Date('2026-10-10T20:00:00Z')
  it('launchd: daemons must run, interval jobs must exit 0, missing jobs fail', () => {
    const out = 'PID\tStatus\tLabel\n69742\t0\tcom.repohq.factory.worker\n-\t1\tcom.user.idea-pipeline\n-\t78\tai.openclaw.gateway\n'
    const evs = launchdEvents(out, now)
    const by = (c: string) => evs.find(x => x.component === c)!
    expect(by('worker').status).toBe('ok')
    expect(by('pipeline')).toMatchObject({ status: 'fail', message: expect.stringMatching(/exited 1/) })
    expect(by('gateway')).toMatchObject({ status: 'fail', message: expect.stringMatching(/not running \(last exit 78\)/) })
    expect(by('headroom')).toMatchObject({ status: 'fail', message: expect.stringMatching(/not loaded/) })
  })
  it('media-gen: an empty or young queue is fine, a job waiting past the limit is stuck', () => {
    expect(mediaQueueEvent([], now)).toMatchObject({ status: 'ok', component: 'media-gen' })
    expect(mediaQueueEvent([now.getTime() - 5 * 60_000, now.getTime()], now)).toMatchObject({ status: 'ok', message: expect.stringMatching(/2 image\/video job\(s\) queued, oldest 5 min/) })
    expect(mediaQueueEvent([now.getTime() - MEDIA_STUCK_MS - 60_000], now)).toMatchObject({ status: 'fail', message: expect.stringMatching(/stuck for 61 min/) })
  })
  it('model router: fails while OpenClaw is held on the local fallback, recovers when the hold expires', () => {
    expect(modelRouterEvent(null, now).status).toBe('ok')
    expect(modelRouterEvent({ cloudLimitedUntil: now.getTime() - 1 }, now).status).toBe('ok')
    expect(modelRouterEvent({ cloudLimitedUntil: now.getTime() + 45 * 60_000, reason: 'rate limit error' }, now))
      .toMatchObject({ status: 'fail', system: 'openclaw', message: expect.stringMatching(/rate limit error.*local-chat until 20:45 UTC/) })
  })
  it('OpenClaw cron runs since the last collect, named by job', () => {
    const lines = [
      JSON.stringify({ ts: 1000, jobId: 'a', action: 'finished', status: 'ok' }),
      JSON.stringify({ ts: 3000, jobId: 'a', action: 'finished', status: 'error', error: 'cron: job execution timed out' }),
      JSON.stringify({ ts: 3500, jobId: 'b', action: 'started' }),
      'not json',
    ]
    const evs = openClawCronEvents(lines, new Map([['a', 'morning-briefing']]), 2000)
    expect(evs).toHaveLength(1)
    expect(evs[0]).toMatchObject({ component: 'cron:morning-briefing', status: 'fail', message: expect.stringMatching(/timed out/) })
  })
  it('GitHub: a disabled cron workflow is a failure (the 60-day trap)', () => {
    const evs = workflowEvents('Github-HQ', [{ name: 'Cron — Sync', state: 'disabled_inactivity' }, { name: 'CI', state: 'active' }, { name: 'Cron — Digest', state: 'active' }], now)
    expect(evs.map(x => [x.component, x.status])).toEqual([['workflow:Cron — Sync', 'fail'], ['workflow:Cron — Digest', 'ok']])
  })
  it('Vercel: each project\'s latest finished production deploy; builds in progress wait', () => {
    const evs = vercelEvents([
      { name: 'repohq', state: 'BUILDING' }, { name: 'repohq', state: 'READY' }, { name: 'repohq', state: 'ERROR' },
      { name: 'open-travel', state: 'ERROR', inspectorUrl: 'https://vercel.com/x' }, { name: 'idea-pages', readyState: 'READY' },
    ], now)
    expect(evs.map(x => [x.component, x.status])).toEqual([['repohq', 'ok'], ['open-travel', 'fail'], ['idea-pages', 'ok']])
    expect(evs[1]!.message).toMatch(/latest production deploy is ERROR: https:\/\/vercel\.com\/x/)
  })
  it('a live product\'s health detail: reports waiting, stuck dates and the paid cap fail; nothing waiting is ok', () => {
    const admin = 'https://botchelor.com/admin'
    const busy = productHealthEvents('botchelor', admin, {
      reports: { episodes: 2, reports: 4, oldest_at: '2026-10-10T18:00:00.000Z' }, stuck_generating: 1, paid_dates: { today: 100, cap: 100 },
    }, now)
    const by = (event: string) => busy.find(x => x.event === event)!
    expect(by('reports')).toMatchObject({ system: 'vercel', component: 'botchelor', status: 'fail', message: expect.stringContaining('2 reported episodes waiting for review at ' + admin) })
    expect(by('stuck-dates')).toMatchObject({ status: 'fail', message: expect.stringMatching(/1 date stuck/) })
    expect(by('paid-cap')).toMatchObject({ status: 'fail', message: expect.stringMatching(/cap reached \(100\/100 today\)/) })
    const quiet = productHealthEvents('botchelor', admin, { reports: { episodes: 0 }, stuck_generating: 0, paid_dates: { today: 3, cap: 100 } }, now)
    expect(quiet.map(x => [x.event, x.status])).toEqual([['reports', 'ok'], ['stuck-dates', 'ok'], ['paid-cap', 'ok']])
    // A cap of 0 means the paid default is off, not reached; a reply without the detail reports nothing.
    expect(productHealthEvents('botchelor', admin, { paid_dates: { today: 0, cap: 0 } }, now)[0]!.status).toBe('ok')
    expect(productHealthEvents('botchelor', admin, {}, now)).toEqual([])
    // Server errors in the last hour fail with the latest one named; none is ok.
    const errs = productHealthEvents('botchelor', admin, { errors: { last_hour: 3, latest: { kind: 'api', route: '/api/assets/:id', message: 'integer out of range' } } }, now)
    expect(errs[0]).toMatchObject({ event: 'errors', status: 'fail', message: expect.stringContaining('3 server errors in the last hour (latest api /api/assets/:id: integer out of range)') })
    expect(productHealthEvents('botchelor', admin, { errors: { last_hour: 0, latest: null } }, now)[0]!.status).toBe('ok')
    // Reported companion replies wait on the admin reports page.
    const companion = productHealthEvents('botchelor', admin, { companion_reports: { open: 2, oldest_at: '2026-11-04T18:00:00.000Z' } }, now)
    expect(companion[0]).toMatchObject({ event: 'companion-reports', status: 'fail', message: expect.stringContaining(`2 reported companion replies waiting for review at ${admin}/reports`), data: { open: 2, oldest_at: '2026-11-04T18:00:00.000Z' } })
    expect(productHealthEvents('botchelor', admin, { companion_reports: { open: 0, oldest_at: null } }, now)[0]).toMatchObject({ event: 'companion-reports', status: 'ok' })
  })
  it("botchelor's report form: an urgent report fails at once, an everyday one after 3 days, none is ok (audit OPS-2)", () => {
    const admin = 'https://botchelor.com/admin'
    const fresh = new Date(now.getTime() - 3_600_000).toISOString()
    const urgent = productHealthEvents('botchelor', admin, { content_reports: { open: 3, urgent: 1, oldest_at: fresh } }, now)[0]!
    expect(urgent).toMatchObject({ event: 'content-reports', status: 'fail', data: { open: 3, urgent: 1 } })
    expect(urgent.message).toContain('1 urgent report (a minor, a real person or an intimate image) to answer within 48 hours at https://botchelor.com/admin/reports, and 2 more')
    expect(productHealthEvents('botchelor', admin, { content_reports: { open: 2, urgent: 0, oldest_at: fresh } }, now)[0]).toMatchObject({ status: 'ok', message: expect.stringContaining('2 reports from the report form waiting') })
    const old = new Date(now.getTime() - CONTENT_REPORT_STALE_MS).toISOString()
    expect(productHealthEvents('botchelor', admin, { content_reports: { open: 1, urgent: 0, oldest_at: old } }, now)[0]).toMatchObject({ status: 'fail', message: expect.stringContaining('waiting 3+ days') })
    expect(productHealthEvents('botchelor', admin, { content_reports: { open: 0, urgent: 0, oldest_at: null } }, now)[0]).toMatchObject({ status: 'ok', message: 'botchelor: no reports from the report form waiting' })
  })
  it('watches After Dark as well as the show', () => {
    expect(HTTP_PROBES.find(p => p.component === 'after-dark')).toMatchObject({ url: 'https://ad.botchelor.com/api/health' })
    expect(HTTP_PROBES.find(p => p.component === 'after-dark')?.wakesNeon).toBeUndefined()
  })
  it("the nightly dump's age: fails past 26 hours or with no dump, and a .partial never counts (audit OPS-3)", () => {
    expect(WATCHED_BACKUPS).toEqual([{ scope: 'botchelor', maxAgeHours: 26 }])
    const h = (n: number) => now.getTime() - n * 3_600_000
    const ok = backupEvent('botchelor', 26, [{ name: 'botchelor-2026-11-27.dump', mtimeMs: h(30) }, { name: 'botchelor-2026-11-28.dump', mtimeMs: h(5) }], now)
    expect(ok).toMatchObject({ system: 'ai-stack', component: 'db-backup', event: 'botchelor-fresh', status: 'ok', message: 'newest botchelor dump is 5 h old (botchelor-2026-11-28.dump)' })
    const stale = backupEvent('botchelor', 26, [{ name: 'botchelor-2026-11-24.dump', mtimeMs: h(80) }, { name: 'botchelor-2026-11-25.dump.partial', mtimeMs: h(55) }, { name: 'last-error.log', mtimeMs: h(1) }], now)
    expect(stale).toMatchObject({ status: 'fail', data: { hours: 80, newest: 'botchelor-2026-11-24.dump' } })
    expect(backupEvent('botchelor', 26, [], now)).toMatchObject({ status: 'fail', message: 'no botchelor database dump in ~/backups/botchelor' })
  })
  it('watches Ollama by its port, not a launchd job, and RepoHQ by its health endpoint', () => {
    // Ollama.app owns :11434, so com.ollama.ollama idles while Ollama is up (false alarms until 2026-10-19).
    expect(WATCHED_JOBS.some(j => j.component === 'ollama')).toBe(false)
    expect(HTTP_PROBES.find(p => p.component === 'ollama')?.url).toContain(':11434')
    // The dashboard sits behind sign-in: its crashes reach the collector as server errors, not a failed probe.
    expect(HTTP_PROBES.find(p => p.system === 'repohq')?.url).toBe('http://127.0.0.1:3200/api/health') // on the Mac since 2026-10-31
    expect(PRODUCT_HEALTH.find(p => p.project === 'repohq')).toMatchObject({ tokenService: 'vault/repohq/CRON_SECRET' })
  })
  it("RepoHQ's health check queries Neon, so its probes wait for the hourly shipment", () => {
    expect(HTTP_PROBES.filter(p => p.wakesNeon).map(p => p.url)).toEqual(['http://127.0.0.1:3200/api/health'])
    expect(PRODUCT_HEALTH.filter(p => p.wakesNeon).map(p => p.project)).toEqual(['botchelor', 'repohq'])
  })
  it('a 402 is down, not up: the hosting account is blocked (2026-10-31: repohq.vercel.app read as healthy for hours)', () => {
    expect(probeUp(200)).toBe(true)
    expect(probeUp(307)).toBe(true)
    expect(probeUp(402)).toBe(false)
    expect(probeUp(404)).toBe(false)
    expect(probeUp(503)).toBe(false)
    expect(probeMessage('https://x.vercel.app/api/health', 402)).toMatch(/hosting account is blocked/)
    expect(probeMessage('https://x/api/health', 500)).toBe('https://x/api/health → HTTP 500')
  })
  it('watches the public signal endpoint, which every demand test and product beacon posts to', () => {
    const p = HTTP_PROBES.find(x => x.component === 'signal')
    expect(p?.url).toMatch(/^https:\/\/idea-factory\.[a-z0-9-]+\.workers\.dev\/api\/health$/)
    expect(p?.wakesNeon).toBeUndefined()
  })
  it('Neon is touched at most once an hour, so it can suspend in between (2026-10-25: out of free compute)', () => {
    expect(neonDue(undefined, now)).toBe(true)
    const shipped = new Date(now.getTime() - 5 * 60_000).toISOString()
    expect(neonDue(shipped, now)).toBe(false)
    expect(neonDue(new Date(now.getTime() - NEON_SHIP_MS + 30_000).toISOString(), now)).toBe(true) // launchd jitter
    expect(neonDue(new Date(now.getTime() - NEON_SHIP_MS + 5 * 60_000).toISOString(), now)).toBe(false)
  })
  it('provider errors in the LiteLLM log (out of credit) become failures', () => {
    const evs = providerEvents('AnthropicError: Your credit balance is too low to access the Anthropic API\n... credit balance is too low', now)
    expect(evs.find(x => x.event === 'anthropic-credit')).toMatchObject({ status: 'fail', message: expect.stringMatching(/2 in the last window/) })
    expect(evs.find(x => x.event === 'provider-auth')!.status).toBe('ok')
  })
  it('probes ship on change and hourly, not every 5 minutes', () => {
    const first = probesToShip([e('ai-stack:litellm:probe', 'ok', now.toISOString())], {}, now)
    expect(first.ship).toHaveLength(1)
    const later = new Date(now.getTime() + 10 * 60_000)
    expect(probesToShip([e('ai-stack:litellm:probe', 'ok', later.toISOString())], first.last, later).ship).toHaveLength(0)
    expect(probesToShip([e('ai-stack:litellm:probe', 'fail', later.toISOString())], first.last, later).ship).toHaveLength(1)
    const hour = new Date(now.getTime() + 61 * 60_000)
    expect(probesToShip([e('ai-stack:litellm:probe', 'ok', hour.toISOString())], first.last, hour).ship).toHaveLength(1)
  })
})

describe('alerts', () => {
  const t0 = new Date('2026-10-10T20:00:00Z')
  it('one alert when something starts failing, a reminder every 6h, one on recovery', () => {
    const a1 = decideAlerts([e('ai-stack:litellm:probe', 'fail', t0.toISOString(), 'down')], { open: {} }, t0)
    expect(a1.alerts.map(a => a.kind)).toEqual(['fail'])
    const t1 = new Date(t0.getTime() + 60 * 60_000)
    expect(decideAlerts([e('ai-stack:litellm:probe', 'fail', t1.toISOString())], a1.state, t1).alerts).toEqual([])
    const t2 = new Date(t0.getTime() + REALERT_MS + 1)
    const a2 = decideAlerts([e('ai-stack:litellm:probe', 'fail', t2.toISOString())], a1.state, t2)
    expect(a2.alerts.map(a => a.kind)).toEqual(['still-failing'])
    const a3 = decideAlerts([e('ai-stack:litellm:probe', 'ok', t2.toISOString(), 'up')], a2.state, t2)
    expect(a3.alerts.map(a => a.kind)).toEqual(['recovered'])
    expect(a3.state.open).toEqual({})
  })
  it('the latest event per fingerprint decides; info events never alert', () => {
    const evs = [e('x:a:b', 'fail', '2026-10-10T20:00:00Z'), e('x:a:b', 'ok', '2026-10-10T20:01:00Z'), e('x:c:d', 'info', '2026-10-10T20:00:00Z')]
    expect(decideAlerts(evs, { open: {} }, t0).alerts).toEqual([])
  })
  it('Slack text says what, how long, and why', () => {
    const text = slackText([{ kind: 'fail', fp: 'ai-stack:litellm:probe', message: 'unreachable', since: t0.toISOString() }, { kind: 'recovered', fp: 'openclaw:frontdoor:launchd', message: 'exited 0', since: new Date(t0.getTime() - 3 * 3_600_000).toISOString() }], t0)
    expect(text).toMatch(/🔴 \*ai-stack:litellm:probe\* — failing: unreachable/)
    expect(text).toMatch(/🟢 \*openclaw:frontdoor:launchd\* — recovered after 3 h: exited 0/)
  })
  it('a failed Slack post is a failure event with the fix; the recovery is logged once', () => {
    const fail = slackPostEvent({ ok: false, error: 'not_in_channel' }, false, t0)!
    expect([fail.status, fingerprint(fail)]).toEqual(['fail', 'repohq:collector:slack-post'])
    expect(fail.message).toMatch(/\/invite @repohqmessage/)
    expect(slackPostEvent({ ok: false, error: 'invalid_auth' }, true, t0)!.message).toMatch(/keychain/)
    expect(slackPostEvent({ ok: true }, true, t0)!.status).toBe('ok')
    expect(slackPostEvent({ ok: true }, false, t0)).toBeNull()
  })
})

describe('reading the shared file', () => {
  it('reads only complete new lines from the stored offset, and restarts after truncation', async () => {
    const { readNewEvents } = await import('../../factory/system/collector')
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'sysev-')), 'events.jsonl')
    writeFileSync(file, JSON.stringify({ system: 'factory', component: 'c', event: 'e', status: 'ok' }) + '\n')
    appendFileSync(file, '{"system":"factory","component":"c","event":"partial"') // no newline yet: not read
    const first = readNewEvents({ offset: 0 }, file)
    expect(first.events).toHaveLength(1)
    appendFileSync(file, ',"status":"fail"}\n')
    const second = readNewEvents({ offset: first.offset }, file)
    expect(second.events.map(x => x.status)).toEqual(['fail'])
    expect(readNewEvents({ offset: 10_000_000 }, file).events).toHaveLength(2) // file shrank: start over
    expect(readNewEvents({ offset: 0 }, path.join(tmpdir(), 'missing-events.jsonl'))).toEqual({ events: [], offset: 0 })
  })
})

describe('morning report', () => {
  it('lists what is failing now and the day\'s volume per system', () => {
    const lines = systemEventLines({ hours: 24, counts: [{ system: 'ai-stack', status: 'ok', n: 20 }, { system: 'ai-stack', status: 'fail', n: 2 }, { system: 'idea-factory', status: 'ok', n: 5 }],
      failingNow: [{ fingerprint: 'ai-stack:litellm-providers:anthropic-credit', message: 'Anthropic API credit is exhausted', ts: '' }] })
    expect(lines[0]).toBe('⚠ Failing now (1):')
    expect(lines[1]).toMatch(/✗ ai-stack:litellm-providers:anthropic-credit: Anthropic API credit/)
    expect(lines[2]).toBe('System log, last 24h: ai-stack 22 (2 failed) · idea-factory 5.')
    expect(systemEventLines({ hours: 24, counts: [], failingNow: [] })).toEqual(['Failing now: nothing, across every system the collector watches.'])
    expect(systemEventLines(null)).toEqual([])
  })
})
