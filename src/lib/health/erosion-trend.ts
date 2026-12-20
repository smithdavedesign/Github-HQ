/**
 * The code-health trend a repo page shows, from the factory's weekly scorecards (`code_erosion`,
 * factory/lib/erosion.ts). The score counts long functions, duplicated blocks and large files, so lower
 * is better. Pure: the page loads the rows (loadErosionRows) and this shapes them.
 */

export interface ErosionRow {
  recordedDate: string
  score: number
  longFunctions: number
  duplicateBlocks: number
  largeFiles: number
  files: number
  lines: number
  details: unknown
}

export interface ErosionSpot {
  where: string
  what: string
}

export interface ErosionTrend {
  latest: ErosionRow
  /** Latest score minus the week before's; null for the first scorecard. Positive is worse. */
  change: number | null
  /** Each of the last three scorecards scored higher than the one before it. */
  worsening: boolean
  /** Oldest first, for the sparkline. */
  scores: { date: string; score: number }[]
  /** The worst places in the latest scorecard: the longest functions, then the largest files. */
  spots: ErosionSpot[]
}

type Details = {
  longest?: { path: string; line: number; lines: number }[]
  largest?: { path: string; lines: number }[]
}

function spotsOf(details: unknown, limit: number): ErosionSpot[] {
  const d = (details && typeof details === 'object' ? details : {}) as Details
  const fns = (d.longest ?? []).map(f => ({ where: `${f.path}:${f.line}`, what: `${f.lines}-line function` }))
  const files = (d.largest ?? []).filter(f => f.lines > 500).map(f => ({ where: f.path, what: `${f.lines} lines` }))
  return [...fns, ...files].slice(0, limit)
}

/** The trend from rows in any order; null when the repo has no scorecard yet. */
export function erosionTrend(rows: ErosionRow[], { spots = 3 } = {}): ErosionTrend | null {
  if (!rows.length) return null
  const sorted = [...rows].sort((a, b) => a.recordedDate.localeCompare(b.recordedDate))
  const latest = sorted[sorted.length - 1]
  const previous = sorted.length > 1 ? sorted[sorted.length - 2] : null
  const [a, b, c] = sorted.slice(-3)
  return {
    latest,
    change: previous ? latest.score - previous.score : null,
    worsening: !!(a && b && c && b.score > a.score && c.score > b.score),
    scores: sorted.map(r => ({ date: r.recordedDate, score: r.score })),
    spots: spotsOf(latest.details, spots),
  }
}

/** How the change reads beside the score. */
export function changeLabel(change: number | null): string {
  if (change === null) return 'First weekly scorecard'
  if (change === 0) return 'Same as last week'
  return change > 0 ? `${change} worse than last week` : `${-change} better than last week`
}

/** SVG polyline points for the scores, fitted to width × height (a flat line for one point). */
export function sparklinePoints(scores: number[], width: number, height: number): string {
  if (!scores.length) return ''
  if (scores.length === 1) return `0,${height / 2} ${width},${height / 2}`
  const min = Math.min(...scores)
  const max = Math.max(...scores)
  const span = max - min || 1
  const step = width / (scores.length - 1)
  return scores.map((s, i) => `${Math.round(i * step * 10) / 10},${Math.round((height - ((s - min) / span) * height) * 10) / 10}`).join(' ')
}
