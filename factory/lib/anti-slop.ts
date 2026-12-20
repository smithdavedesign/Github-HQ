import type { DiffInfo, Verdict } from './verify'

/**
 * Anti-slop lint step (2026-12-20). It runs inside the deterministic judge, after the integrity
 * rules and before the adversarial reviewer, so a change with generic AI patterns never reaches a
 * model review or a PR. Pure and diff-only like judge-rules.ts: each rule looks at the lines a
 * change adds, ignores lines it only moved, and returns a rejection that quotes the line, which the
 * next tier's builder is shown (factory/run.ts) so it can fix that and not repeat it.
 *
 * Sources: Dex Horthy's "12 Rules for a Software Factory That Doesn't Ship Slop" (AI Engineer Code
 * Summit 2026), miqdadbadjuber/anti-slop's rule lists and the No AI Slop Manifesto, restated as
 * checks rather than copied. Thresholds are deliberately loose: one chatty comment or one gradient
 * passes; a pattern repeated across the change doesn't.
 */

type Rejection = Verdict | null
const reject = (reason: string): Verdict => ({ ok: false, reason })

const CODE_FILE = /\.(?:[cm]?[jt]sx?|mts|cts|vue|svelte)$/
const UI_FILE = /\.(?:[jt]sx|vue|svelte|html|astro|mdx)$/
const TEST_FILE = /(^|\/)(__tests__|tests?|e2e)\/|\.(test|spec)\.[cm]?[jt]sx?$/
const COMMENT_ONLY = /^\s*(\/\/|\/?\*|#|<!--|\{\s*\/\*)/

const quote = (line: string) => `"${line.trim().slice(0, 80)}"`

/** Added lines per file, minus lines that also appear as removed in that file (moved, not new). */
export function newLines(diff: DiffInfo, file: string): string[] {
  const removed = new Map<string, number>()
  for (const l of diff.removedLinesByFile?.[file] ?? []) removed.set(l.trim(), (removed.get(l.trim()) ?? 0) + 1)
  const out: string[] = []
  for (const l of diff.addedLinesByFile?.[file] ?? []) {
    const n = removed.get(l.trim()) ?? 0
    if (n > 0) removed.set(l.trim(), n - 1)
    else out.push(l)
  }
  return out
}

// ─── Type escapes ────────────────────────────────────────────────────────────

const ANY = /\bas\s+any\b|<any>\s*[\w(]|:\s*any\b(?!\w)|\bany\[\]|Array<any>|Record<string,\s*any>/
/** A reason in a comment on the same line or the line above: "// any: <why>", "// reason: …", "// SAFETY: …". */
const JUSTIFIED = /\/\/\s*(?:any|reason|why|safety|because)\b\s*[:-]?\s*\S{3,}|\/\*\s*(?:any|reason|why|safety|because)\b\s*[:-]?\s*\S{3,}/i

/**
 * Explicit `any` in source needs a written reason next to it, whatever the task. (fix-types and
 * fix-lint tasks get the stricter typeEscapes rule in judge-rules.ts: no new `any` at all.)
 * Suppression comments are already rejected outright by the judge's CHEATS list.
 */
export function unjustifiedAny(diff: DiffInfo): Rejection {
  for (const file of Object.keys(diff.addedLinesByFile ?? {})) {
    if (!CODE_FILE.test(file) || TEST_FILE.test(file) || file.endsWith('.d.ts')) continue
    const added = diff.addedLinesByFile?.[file] ?? []
    const fresh = new Set(newLines(diff, file))
    for (let i = 0; i < added.length; i++) {
      const line = added[i]
      if (!fresh.has(line) || COMMENT_ONLY.test(line) || !ANY.test(line)) continue
      if (JUSTIFIED.test(line) || (i > 0 && JUSTIFIED.test(added[i - 1]))) continue
      return reject(`uses \`any\` without a reason in ${file} (${quote(line)}); type it, or add "// any: <why>" next to it`)
    }
  }
  return null
}

// ─── Chatty comments ─────────────────────────────────────────────────────────

/** Comments that narrate the next line instead of explaining why. */
const CHATTY = new RegExp(String.raw`^\s*(?:\/\/|\/?\*|#)\s*(?:` + [
  'initiali[sz]e (?:the |a |an )?\\w+',
  'import (?:the |necessary |required )?(?:modules|dependencies|libraries|packages|react|components)',
  'define (?:the |a |an )?(?:function|variable|constant|component|interface|type|props)',
  'declare (?:the |a )?\\w+',
  'create (?:a |an |the )?new \\w+',
  'set (?:the |up the )?(?:variable|state|value)',
  'return (?:the )?(?:result|value|response|component|data|jsx)',
  'call (?:the )?(?:function|api|method)',
  'loop (?:through|over) (?:the |each |all )?\\w+',
  'iterate (?:through|over) (?:the |each |all )?\\w+',
  'increment (?:the )?\\w+',
  'check if (?:the )?\\w+ (?:is|exists)',
  'get (?:the )?(?:data|value|result|response)',
  'export (?:the )?(?:component|function|module|default)',
  'main (?:function|component|logic)',
  'helper function',
  'end of (?:function|file|component|loop)',
  '(?:render|return) (?:the )?(?:ui|jsx|component|markup)',
  'handle (?:the )?(?:click|change|submit|error)s?$',
].join('|') + String.raw`)\b`, 'i')
/** Banner and separator comments, such as a line of ===== or ----- around a section name. */
const BANNER = /^\s*(?:\/\/|\/\*|#)\s*[=\-*#~]{5,}/

export const MAX_CHATTY_COMMENTS = 3

/** A change that adds MAX_CHATTY_COMMENTS or more comments that only restate the code. */
export function chattyComments(diff: DiffInfo): Rejection {
  const hits: { file: string; line: string }[] = []
  for (const file of Object.keys(diff.addedLinesByFile ?? {})) {
    if (!CODE_FILE.test(file)) continue
    for (const line of newLines(diff, file)) if (CHATTY.test(line) || BANNER.test(line)) hits.push({ file, line })
  }
  if (hits.length < MAX_CHATTY_COMMENTS) return null
  return reject(`adds ${hits.length} comments that restate the code (e.g. ${hits[0].file}: ${quote(hits[0].line)}); comments should say why, or be deleted`)
}

// ─── UI slop ─────────────────────────────────────────────────────────────────

/** Marketing copy that marks a page as template output. Matched case-insensitively in UI files. */
const CLICHE_COPY = new RegExp([
  'welcome to the future of',
  'supercharge your',
  'unlock the (?:power|potential) of',
  'revolutioni[sz]e (?:the way|your)',
  'take your \\w+ to the next level',
  'seamless(?:ly)? integrat',
  'next[- ]gen(?:eration)? \\w+ platform',
  'game[- ]chang(?:er|ing)',
  'cutting[- ]edge solution',
  'empower(?:s|ing)? (?:you|your|teams|businesses) to',
  'elevate your',
  'lorem ipsum',
  'your (?:company|brand) name here',
  'trusted by (?:thousands|millions|leading)',
].join('|'), 'i')

/** Decorative gradients from Tailwind's default violet-blue-pink range. */
const STOCK_GRADIENT = /\bbg-gradient-to-[a-z]{1,2}\b[^"'`]*\bfrom-(?:purple|violet|indigo|fuchsia|pink|blue)-\d{2,3}\b/
/** The stock AI card: big radius, drop shadow and a gray hairline border on one element. */
const STOCK_CARD = /(?=.*\brounded-(?:xl|2xl|3xl)\b)(?=.*\bshadow-(?:md|lg|xl|2xl)\b)(?=.*\bborder-(?:gray|slate|zinc|neutral)-(?:100|200|300)\b)/

/** Tailwind's built-in colour scale on a utility class: `bg-zinc-900`, `text-blue-500`. */
const DEFAULT_PALETTE = /\b(?:bg|text|border|from|to|via|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950)\b/
export const MAX_DEFAULT_PALETTE = 5

export const MAX_STOCK_GRADIENTS = 2
export const MAX_STOCK_CARDS = 3

/**
 * - cliché copy in anything a visitor reads: rejected on sight;
 * - stock gradients (MAX_STOCK_GRADIENTS or more) or the stock card (MAX_STOCK_CARDS or more)
 *   repeated across one change: a page built from the template instead of the repo's own design.
 * When the repo has its own design tokens (`hasDesignTokens`), Tailwind's default palette on new
 * markup counts as stock too: the change should use the project's tokens.
 */
export function uiSlop(diff: DiffInfo, opts: { hasDesignTokens?: boolean } = {}): Rejection {
  let gradients = 0
  let cards = 0
  let palette = 0
  let firstPalette: { file: string; line: string } | null = null
  for (const file of Object.keys(diff.addedLinesByFile ?? {})) {
    if (!UI_FILE.test(file) || TEST_FILE.test(file)) continue
    for (const line of newLines(diff, file)) {
      if (COMMENT_ONLY.test(line)) continue
      const copy = CLICHE_COPY.exec(line)
      if (copy) return reject(`adds stock marketing copy in ${file} ("${copy[0]}"); say what the product does in plain words`)
      if (STOCK_GRADIENT.test(line)) gradients++
      if (STOCK_CARD.test(line)) cards++
      if (opts.hasDesignTokens && DEFAULT_PALETTE.test(line)) { palette++; firstPalette ??= { file, line } }
    }
  }
  if (gradients >= MAX_STOCK_GRADIENTS) return reject(`adds ${gradients} stock purple-blue gradients; use the project's own colours, or none`)
  if (cards >= MAX_STOCK_CARDS) return reject(`adds ${cards} identical stock cards (rounded, shadow, gray border); give the layout its own hierarchy`)
  if (palette >= MAX_DEFAULT_PALETTE && firstPalette) {
    return reject(`uses Tailwind's default palette ${palette} times though the repo has design tokens (e.g. ${firstPalette.file}: ${quote(firstPalette.line)}); use the project's tokens`)
  }
  return null
}

/**
 * Whether a repo defines its own design tokens: a Tailwind v4 `@theme` block, CSS custom colour
 * properties, or a tokens file. Read from file names and the contents of a few small style files.
 */
export function hasDesignTokens(repoFiles: string[], read: (file: string) => string | null): boolean {
  if (repoFiles.some(f => /(^|\/)(design-)?tokens?\.(json|ts|js|css)$/i.test(f))) return true
  const styles = repoFiles.filter(f => /\.css$/.test(f) && !/node_modules|\.next\//.test(f)).slice(0, 20)
  return styles.some(f => {
    const css = read(f) ?? ''
    return /@theme\b/.test(css) || /--(?:color|colour|brand|accent|surface|primary)[\w-]*\s*:/.test(css)
  })
}

// ─── The step ────────────────────────────────────────────────────────────────

/** Every anti-slop rule, first rejection wins. */
export function antiSlop(diff: DiffInfo, opts: { hasDesignTokens?: boolean } = {}): Rejection {
  return unjustifiedAny(diff) ?? uiSlop(diff, opts) ?? chattyComments(diff)
}
