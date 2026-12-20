import { describe, expect, it } from 'vitest'
import {
  churn, duplicateBlocks, erosionDue, erosionLines, isSource, longFunctions, measureErosion, refactorRequest, score,
  worseTwoWeeksRunning, type ErosionEntry,
} from '../../factory/lib/erosion'
import { evalCandidateLines, evalCandidates } from '../../factory/lib/eval-candidates'
import { sessionLine } from '../../factory/lib/pr'
import type { AttemptEntry, LedgerEntry } from '../../factory/lib/ledger'

const body = (n: number) => Array.from({ length: n }, (_, i) => `  const v${i} = compute(${i}) + other(${i})`).join('\n')

describe('erosion scorecard', () => {
  it('counts only hand-written source', () => {
    expect(isSource('src/lib/a.ts')).toBe(true)
    expect(isSource('src/lib/a.test.ts')).toBe(false)
    expect(isSource('tests/unit/a.ts')).toBe(false)
    expect(isSource('dist/a.js')).toBe(false)
    expect(isSource('drizzle/0001.sql')).toBe(false)
    expect(isSource('README.md')).toBe(false)
  })
  it('finds functions, methods and arrow functions over the limit, not if blocks', () => {
    const src = `export function big(a: number) {\n  if (a) {\n    x()\n  }\n${body(90)}\n}\nconst small = () => {\n  return 1\n}\nclass A {\n  method(x: string): void {\n${body(85)}\n  }\n}\n`
    expect(longFunctions(src)).toEqual([{ line: 1, lines: 95 }, { line: 100, lines: 87 }])
    expect(longFunctions(`if (x) {\n${body(100)}\n}`)).toEqual([])
  })
  it('counts repeated blocks across files, with an example', () => {
    const block = Array.from({ length: 6 }, (_, i) => `const thing${i} = makeSomething(${i}, 'x')`).join('\n')
    expect(duplicateBlocks([{ path: 'a.ts', text: block }, { path: 'b.ts', text: block }])).toEqual({ count: 1, example: { a: 'a.ts:1', b: 'b.ts:1' } })
    expect(duplicateBlocks([{ path: 'a.ts', text: block }]).count).toBe(0)
  })
  it('adds up source churn from git numstat', () => {
    expect(churn('10\t2\tsrc/a.ts\n5\t5\ttests/a.test.ts\n-\t-\timg.png')).toEqual({ added: 10, deleted: 2 })
  })
  it('measures a repo and scores it', () => {
    const m = measureErosion([{ path: 'src/a.ts', text: `export function big() {\n${body(90)}\n}` }, { path: 'src/a.test.ts', text: body(900) }], '')
    expect(m).toMatchObject({ files: 1, longFunctions: 1, largeFiles: 0, duplicateBlocks: 0 })
    expect(score(m)).toBe(1)
  })

  const entry = (s: number, day: number): ErosionEntry => ({
    type: 'erosion', repo: 'o/app', at: `2026-12-${String(day).padStart(2, '0')}T08:00:00Z`, score: s,
    metrics: { ...measureErosion([], ''), longFunctions: s, longest: [{ path: 'src/big.ts', line: 3, lines: 120 }] },
  })
  it('is due weekly per repo', () => {
    expect(erosionDue([], 'o/app', new Date('2026-12-01T00:00:00Z'))).toBe(true)
    expect(erosionDue([entry(1, 1)], 'o/app', new Date('2026-12-04T00:00:00Z'))).toBe(false)
    expect(erosionDue([entry(1, 1)], 'o/app', new Date('2026-12-08T08:00:00Z'))).toBe(true)
    expect(erosionDue([entry(1, 1)], 'o/other', new Date('2026-12-02T00:00:00Z'))).toBe(true)
  })
  it('flags a repo that got worse two weeks running, with the refactor to ask for', () => {
    expect(worseTwoWeeksRunning([entry(1, 1), entry(2, 8), entry(3, 15)])).toBe(true)
    expect(worseTwoWeeksRunning([entry(1, 1), entry(3, 8), entry(3, 15)])).toBe(false)
    expect(worseTwoWeeksRunning([entry(1, 8), entry(2, 15)])).toBe(false)
    const lines = erosionLines([entry(1, 1), entry(2, 8), entry(3, 15)], ['o/app'])
    expect(lines[0]).toMatch(/^app: erosion 3 \(\+1 on last week\): 3 long functions, 0 duplicated blocks, 0 files over 500 lines/)
    expect(lines[1]).toContain('Worse two weeks running')
    expect(lines[1]).toContain(refactorRequest('o/app', entry(3, 15).metrics))
    expect(refactorRequest('o/app', entry(3, 15).metrics)).toMatch(/^Refactor app without changing behaviour: split or simplify src\/big\.ts:3 \(120-line function\)/)
    expect(erosionLines([], ['o/app'])).toEqual(['No erosion scorecards yet: each repo gets one on its first factory cycle of the week.'])
  })
})

describe('failed runs become judge test cases', () => {
  const now = new Date('2026-12-20T08:00:00Z')
  const attempt = (id: string): AttemptEntry => ({
    type: 'attempt', id, runId: 'r', at: '2026-12-18T00:00:00Z', repo: 'o/app', kind: 'fix-types', taskTier: 1, tier: 'M1',
    model: 'm', harness: 'h', outcome: 'verified', reason: 'ok', exploring: false,
  } as AttemptEntry)
  const entries: LedgerEntry[] = [
    attempt('aaaaaaaa-1'), attempt('bbbbbbbb-2'), attempt('cccccccc-3'), attempt('dddddddd-4'),
    { type: 'postmerge', attemptId: 'aaaaaaaa-1', at: '2026-12-19T00:00:00Z', sha: 's', passed: false, reason: 'CI red on main', revertUrl: 'u' },
    { type: 'resolution', attemptId: 'bbbbbbbb-2', at: '2026-12-19T01:00:00Z', outcome: 'rejected' },
    { type: 'resolution', attemptId: 'cccccccc-3', at: '2026-12-19T02:00:00Z', outcome: 'merged' },
    { type: 'resolution', attemptId: 'dddddddd-4', at: '2026-11-01T00:00:00Z', outcome: 'rejected' },
  ]
  it('names reverted merges and PRs the owner closed, newest first, within the window', () => {
    const c = evalCandidates(entries, [], now)
    expect(c.map(x => x.attemptId)).toEqual(['bbbbbbbb-2', 'aaaaaaaa-1'])
    expect(c[1].why).toMatch(/reverted for turning the base branch red \(CI red on main\)/)
    expect(c[1].command).toBe('npm run factory:judge-fixture -- aaaaaaaa-1 --expect=reject --source="o/app fix-types: merged, then reverted for turning the base branch red (CI red on main)"')
  })
  it('skips changes that already have a fixture', () => {
    expect(evalCandidates(entries, ['app-fix-types-aaaaaaaa.json'], now).map(x => x.attemptId)).toEqual(['bbbbbbbb-2'])
  })
  it('reports nothing when there is nothing to add', () => {
    expect(evalCandidateLines([])).toEqual([])
    expect(evalCandidateLines(evalCandidates(entries, [], now))[0]).toMatch(/^2 changes the judge passed turned out wrong/)
  })
})

describe('PRs link to the session that wrote them', () => {
  it('names the attempt, the run folder and the fixture command', () => {
    const line = sessionLine({ attemptId: 'abc-123', runId: '2026-12-20T00-05' })
    expect(line).toContain('attempt `abc-123` in run `2026-12-20T00-05`')
    expect(line).toContain('`logs/2026-12-20T00-05/`')
    expect(line).toContain('npm run factory:judge-fixture -- abc-123')
  })
})
