import type { LedgerEntry } from './ledger'

/**
 * Erosion scorecard (2026-12-20, the AI factory upgrade spec's parked items). SlopCodeBench found that agents
 * re-implement code they already wrote, rarely delete and pile up complexity: every change passes its checks while
 * the codebase gets harder to change. Once a week per repo the factory records a few numbers that show that drift,
 * and the morning report says when a repo got worse two weeks running, with the refactor to ask for.
 *
 * Pure: callers hand in file contents and `git log --numstat` text. Heuristics, not a parser: the trend matters,
 * not the exact count.
 */

export interface ErosionMetrics {
  /** Source files counted (tests, generated and vendored code left out). */
  files: number
  lines: number
  /** The five largest source files by line count. */
  largest: { path: string; lines: number }[]
  /** Source files over LARGE_FILE_LINES. */
  largeFiles: number
  /** Functions longer than LONG_FUNCTION_LINES, with the five longest. */
  longFunctions: number
  longest: { path: string; line: number; lines: number }[]
  /** Blocks of DUPLICATE_WINDOW meaningful lines that appear more than once (extra copies counted). */
  duplicateBlocks: number
  duplicateExample: { a: string; b: string } | null
  /** Source lines added and deleted in the last 7 days. */
  added7d: number
  deleted7d: number
}

export interface ErosionEntry {
  type: 'erosion'
  repo: string
  at: string
  metrics: ErosionMetrics
  /** score(metrics), stored so the trend survives a change to the formula. */
  score: number
}

export const LARGE_FILE_LINES = 500
export const LONG_FUNCTION_LINES = 80
export const DUPLICATE_WINDOW = 6
export const EROSION_EVERY_DAYS = 7

const SOURCE = /\.(?:[cm]?[jt]sx?|mts|cts|vue|svelte|py|go|rb)$/
const SKIP = /(^|\/)(node_modules|dist|build|out|coverage|vendor|\.next|\.turbo|__generated__|generated|migrations?|drizzle)\/|\.(?:min|d)\.[jt]s$|(^|\/)(__tests__|tests?|e2e|fixtures?|judge-fixtures)\/|\.(test|spec|stories)\.[cm]?[jt]sx?$/

/** Whether a tracked path counts as hand-written source. */
export function isSource(path: string): boolean {
  return SOURCE.test(path) && !SKIP.test(path)
}

/** A line that opens a function body: declarations, methods and arrow functions ending in `{`. */
const FUNCTION_START = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\b|(?:public|private|protected|static|async|get|set|\s)*(?!(?:if|for|while|switch|catch|with|else)\b)[A-Za-z_$][\w$]*\s*\([^;]*\)\s*(?::[^={]+)?\{\s*$|.*=>\s*\{\s*$|def\s+\w+\s*\(|func\s+)/

/** Functions over `limit` lines in one file, by brace depth (Python and Go bodies are skipped). */
export function longFunctions(text: string, limit = LONG_FUNCTION_LINES): { line: number; lines: number }[] {
  const out: { line: number; lines: number }[] = []
  const open: { line: number; depth: number }[] = []
  let depth = 0
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const code = lines[i].replace(/\/\/.*$/, '').replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '""')
    const starts = FUNCTION_START.test(lines[i]) && code.trimEnd().endsWith('{')
    for (const ch of code) {
      if (ch === '{') depth++
      else if (ch === '}') {
        depth--
        const top = open[open.length - 1]
        if (top && depth === top.depth) {
          open.pop()
          const length = i - top.line + 1
          if (length > limit) out.push({ line: top.line + 1, lines: length })
        }
      }
    }
    if (starts) open.push({ line: i, depth: depth - 1 })
  }
  return out
}

/** A line worth comparing for duplication: not blank, a brace, an import or a comment. */
function meaningful(line: string): string | null {
  const t = line.trim()
  if (t.length < 12 || /^(?:import|export \{|\/\/|\/?\*|#|[{}()[\];,]+$)/.test(t)) return null
  return t.replace(/\s+/g, ' ')
}

/** Extra copies of DUPLICATE_WINDOW-line blocks across files (pure). */
export function duplicateBlocks(files: { path: string; text: string }[], window = DUPLICATE_WINDOW): { count: number; example: { a: string; b: string } | null } {
  const seen = new Map<string, string>()
  let count = 0
  let example: { a: string; b: string } | null = null
  for (const f of files) {
    const rows = f.text.split('\n').map((l, i) => ({ text: meaningful(l), line: i + 1 })).filter((r): r is { text: string; line: number } => r.text !== null)
    for (let i = 0; i + window <= rows.length; i += window) {
      const key = rows.slice(i, i + window).map(r => r.text).join('\n')
      const where = `${f.path}:${rows[i].line}`
      const first = seen.get(key)
      if (first === undefined) seen.set(key, where)
      else { count++; example ??= { a: first, b: where } }
    }
  }
  return { count, example }
}

/** Source lines added and deleted, from `git log --numstat --format=` output. */
export function churn(numstat: string): { added: number; deleted: number } {
  let added = 0
  let deleted = 0
  for (const line of numstat.split('\n')) {
    const m = /^(\d+)\t(\d+)\t(.+)$/.exec(line)
    if (m && isSource(m[3])) { added += Number(m[1]); deleted += Number(m[2]) }
  }
  return { added, deleted }
}

export function measureErosion(files: { path: string; text: string }[], numstat: string): ErosionMetrics {
  const source = files.filter(f => isSource(f.path))
  const sized = source.map(f => ({ path: f.path, lines: f.text.split('\n').length })).sort((a, b) => b.lines - a.lines)
  const long = source.flatMap(f => longFunctions(f.text).map(fn => ({ path: f.path, ...fn }))).sort((a, b) => b.lines - a.lines)
  const dup = duplicateBlocks(source)
  const { added, deleted } = churn(numstat)
  return {
    files: source.length,
    lines: sized.reduce((n, f) => n + f.lines, 0),
    largest: sized.slice(0, 5),
    largeFiles: sized.filter(f => f.lines > LARGE_FILE_LINES).length,
    longFunctions: long.length,
    longest: long.slice(0, 5),
    duplicateBlocks: dup.count,
    duplicateExample: dup.example,
    added7d: added,
    deleted7d: deleted,
  }
}

/** One number to trend: long functions, duplicated blocks and large files weigh the same. */
export function score(m: ErosionMetrics): number {
  return m.longFunctions + m.duplicateBlocks + m.largeFiles
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

const isErosion = (e: LedgerEntry): e is ErosionEntry => e.type === 'erosion'

/** A repo's scorecards, oldest first. */
export function erosionHistory(entries: LedgerEntry[], repo: string): ErosionEntry[] {
  return entries.filter(isErosion).filter(e => e.repo === repo).sort((a, b) => a.at.localeCompare(b.at))
}

/** Due when the repo has no scorecard from the last EROSION_EVERY_DAYS days. */
export function erosionDue(entries: LedgerEntry[], repo: string, now: Date): boolean {
  const last = erosionHistory(entries, repo).at(-1)
  return !last || now.getTime() - new Date(last.at).getTime() >= EROSION_EVERY_DAYS * 86_400_000 - 3_600_000
}

/** Worse two weeks running: each of the last three scorecards scores higher than the one before. */
export function worseTwoWeeksRunning(history: ErosionEntry[]): boolean {
  const [a, b, c] = history.slice(-3)
  return !!(a && b && c && b.score > a.score && c.score > b.score)
}

/** The refactor to ask the factory for (Agent HQ's front door), naming the worst spots. */
export function refactorRequest(repo: string, m: ErosionMetrics): string {
  const spots = [
    ...m.longest.slice(0, 3).map(f => `${f.path}:${f.line} (${f.lines}-line function)`),
    ...(m.duplicateExample ? [`the duplicated block at ${m.duplicateExample.a} and ${m.duplicateExample.b}`] : []),
    ...m.largest.filter(f => f.lines > LARGE_FILE_LINES).slice(0, 2).map(f => `${f.path} (${f.lines} lines)`),
  ]
  return `Refactor ${repo.split('/')[1] ?? repo} without changing behaviour: split or simplify ${spots.join(', ') || 'its largest files'}. Reuse existing helpers, delete what becomes dead, keep every check passing.`
}

/** Morning report lines: the trend per repo, and the refactor to ask for where it got worse two weeks running. */
export function erosionLines(entries: LedgerEntry[], repos: string[]): string[] {
  const out: string[] = []
  for (const repo of repos) {
    const h = erosionHistory(entries, repo)
    const last = h.at(-1)
    if (!last) continue
    const prev = h.at(-2)
    const m = last.metrics
    const delta = prev ? ` (${last.score > prev.score ? '+' : ''}${last.score - prev.score} on last week)` : ''
    out.push(`${repo.split('/')[1] ?? repo}: erosion ${last.score}${delta}: ${count(m.longFunctions, 'long function')}, ${count(m.duplicateBlocks, 'duplicated block')}, ${count(m.largeFiles, 'file')} over ${LARGE_FILE_LINES} lines; ${m.added7d} lines added and ${m.deleted7d} deleted this week.`)
    if (worseTwoWeeksRunning(h)) out.push(`  Worse two weeks running. To ask for the refactor in Agent HQ: "${refactorRequest(repo, m)}"`)
  }
  return out.length ? out : ['No erosion scorecards yet: each repo gets one on its first factory cycle of the week.']
}
