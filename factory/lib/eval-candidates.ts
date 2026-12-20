import type { AttemptEntry, LedgerEntry, PostmergeEntry, ResolutionEntry } from './ledger'

/**
 * Failed runs become judge test cases (2026-12-20, the AI factory upgrade spec's parked items). When the judge
 * passed a change that turned out wrong (a merge auto-reverted for breaking the base branch, or a verified PR
 * the owner closed without merging), the morning report names it with the one command that turns it into a
 * regression fixture (factory/bin/judge-fixture.ts). Adding the fixture stays the owner's call: it fails CI until
 * the judge learns to reject that change, which is the point.
 */

export interface EvalCandidate {
  attemptId: string
  repo: string
  kind: string
  why: string
  command: string
}

export const CANDIDATE_WINDOW_DAYS = 14

const quoteArg = (s: string) => s.replace(/["\\$`]/g, '').slice(0, 120)

/** Attempts the judge accepted that a revert or the owner later turned down, newest first (pure). */
export function evalCandidates(entries: LedgerEntry[], fixtureNames: string[], now: Date, windowDays = CANDIDATE_WINDOW_DAYS): EvalCandidate[] {
  const recent = (iso: string) => now.getTime() - new Date(iso).getTime() <= windowDays * 86_400_000
  const attempts = new Map(entries.filter((e): e is AttemptEntry => e.type === 'attempt' && e.outcome === 'verified').map(a => [a.id, a]))
  const covered = (id: string) => fixtureNames.some(n => n.includes(id.slice(0, 8).toLowerCase()))
  const out: EvalCandidate[] = []
  const add = (id: string, why: string, at: string) => {
    const a = attempts.get(id)
    if (!a || !recent(at) || covered(id) || out.some(c => c.attemptId === id)) return
    const source = `${a.repo} ${a.kind}: ${why}`
    out.push({
      attemptId: id, repo: a.repo, kind: a.kind, why,
      command: `npm run factory:judge-fixture -- ${id} --expect=reject --source="${quoteArg(source)}"`,
    })
  }
  const events = entries
    .filter((e): e is PostmergeEntry | ResolutionEntry => (e.type === 'postmerge' && !e.passed && !e.revert) || (e.type === 'resolution' && e.outcome === 'rejected'))
    .sort((x, y) => y.at.localeCompare(x.at))
  for (const e of events) {
    if (e.type === 'postmerge') add(e.attemptId, `merged, then reverted for turning the base branch red (${e.reason})`, e.at)
    else add(e.attemptId, 'the owner closed the PR without merging', e.at)
  }
  return out
}

/** Morning report lines (QA section). */
export function evalCandidateLines(candidates: EvalCandidate[], max = 5): string[] {
  if (!candidates.length) return []
  return [
    `${candidates.length === 1 ? 'One change' : `${candidates.length} changes`} the judge passed turned out wrong in the last ${CANDIDATE_WINDOW_DAYS} days. Each can become a judge test case (it fails until the judge learns to reject it):`,
    ...candidates.slice(0, max).map(c => `${c.repo.split('/')[1] ?? c.repo} ${c.kind}: ${c.why}. ${c.command}`),
    ...(candidates.length > max ? [`…and ${candidates.length - max} more.`] : []),
  ]
}
