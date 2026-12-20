import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { changeLabel, erosionTrend, sparklinePoints, type ErosionRow } from '@/lib/health/erosion-trend'
import { erosionRowValues } from '../../factory/lib/sink'
import { splitStatements } from '../../factory/bin/migrate'
import type { ErosionEntry } from '../../factory/lib/erosion'

const row = (recordedDate: string, score: number, details: unknown = null): ErosionRow =>
  ({ recordedDate, score, longFunctions: score, duplicateBlocks: 0, largeFiles: 0, files: 40, lines: 4000, details })

describe('erosionTrend', () => {
  it('is null before the first scorecard', () => {
    expect(erosionTrend([])).toBeNull()
  })

  it('takes the newest scorecard whatever order the rows come in, and compares it with the week before', () => {
    const t = erosionTrend([row('2026-12-20', 12), row('2026-12-06', 15), row('2026-12-13', 14)])!
    expect(t.latest.recordedDate).toBe('2026-12-20')
    expect(t.change).toBe(-2)
    expect(t.scores.map(s => s.score)).toEqual([15, 14, 12])
    expect(t.worsening).toBe(false)
  })

  it('flags a repo that got worse two weeks running, and only then', () => {
    expect(erosionTrend([row('2026-12-06', 10), row('2026-12-13', 11), row('2026-12-20', 13)])!.worsening).toBe(true)
    expect(erosionTrend([row('2026-12-06', 10), row('2026-12-13', 11), row('2026-12-20', 11)])!.worsening).toBe(false)
    expect(erosionTrend([row('2026-12-13', 10), row('2026-12-20', 13)])!.worsening).toBe(false)
  })

  it('names the longest functions first, then files over 500 lines', () => {
    const details = {
      longest: [{ path: 'src/a.ts', line: 10, lines: 140 }, { path: 'src/b.ts', line: 3, lines: 95 }],
      largest: [{ path: 'src/big.ts', lines: 900 }, { path: 'src/ok.ts', lines: 300 }],
    }
    const t = erosionTrend([row('2026-12-20', 3, details)], { spots: 5 })!
    expect(t.spots).toEqual([
      { where: 'src/a.ts:10', what: '140-line function' },
      { where: 'src/b.ts:3', what: '95-line function' },
      { where: 'src/big.ts', what: '900 lines' },
    ])
    expect(erosionTrend([row('2026-12-20', 3, details)])!.spots).toHaveLength(3)
    expect(erosionTrend([row('2026-12-20', 3, 'not an object')])!.spots).toEqual([])
  })
})

describe('changeLabel', () => {
  it('reads lower as better', () => {
    expect(changeLabel(null)).toBe('First weekly scorecard')
    expect(changeLabel(0)).toBe('Same as last week')
    expect(changeLabel(3)).toBe('3 worse than last week')
    expect(changeLabel(-2)).toBe('2 better than last week')
  })
})

describe('sparklinePoints', () => {
  it('puts the highest score at the top and the lowest at the bottom', () => {
    expect(sparklinePoints([10, 20, 15], 100, 20)).toBe('0,20 50,0 100,10')
  })
  it('draws a flat line for one score or for equal scores', () => {
    expect(sparklinePoints([7], 100, 20)).toBe('0,10 100,10')
    expect(sparklinePoints([5, 5], 100, 20)).toBe('0,20 100,20')
    expect(sparklinePoints([], 100, 20)).toBe('')
  })
})

describe('erosionRowValues', () => {
  it('turns a ledger scorecard into one code_erosion row per repo per day', () => {
    const entry: ErosionEntry = {
      type: 'erosion', repo: 'o/r', at: '2026-12-20T09:15:00.000Z', score: 9,
      metrics: {
        files: 40, lines: 4000, largest: [{ path: 'src/big.ts', lines: 900 }], largeFiles: 1,
        longFunctions: 6, longest: [{ path: 'src/a.ts', line: 10, lines: 140 }], duplicateBlocks: 2,
        duplicateExample: { a: 'src/a.ts:1', b: 'src/b.ts:4' }, added7d: 120, deleted7d: 30,
      },
    }
    expect(erosionRowValues(entry, 42)).toEqual({
      repoId: 42, recordedDate: '2026-12-20', recordedAt: new Date('2026-12-20T09:15:00.000Z'), score: 9,
      longFunctions: 6, duplicateBlocks: 2, largeFiles: 1, files: 40, lines: 4000, added7d: 120, deleted7d: 30,
      details: { largest: entry.metrics.largest, longest: entry.metrics.longest, duplicateExample: entry.metrics.duplicateExample },
    })
  })
})

describe('code_erosion migration', () => {
  it('is additive and safe to run twice', () => {
    const stmts = splitStatements(readFileSync(path.resolve(__dirname, '../../factory/sql/0006_code_erosion.sql'), 'utf8'))
    expect(stmts).toHaveLength(3)
    expect(stmts[0]).toMatch(/^CREATE TABLE IF NOT EXISTS "code_erosion"/)
    expect(stmts[1]).toMatch(/^DO \$\$[\s\S]*IF NOT EXISTS[\s\S]*END \$\$;$/)
    expect(stmts[2]).toMatch(/^CREATE UNIQUE INDEX IF NOT EXISTS "code_erosion_repo_date_idx"/)
    // ON DELETE cascade on the foreign key is fine; a statement that drops or deletes is not.
    expect(stmts.join('\n')).not.toMatch(/\b(?:DROP|TRUNCATE|ALTER COLUMN)\b|^\s*DELETE\b/im)
  })
})
