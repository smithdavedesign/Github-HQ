import { describe, expect, it } from 'vitest'
import { antiSlop, chattyComments, hasDesignTokens, newLines, uiSlop, unjustifiedAny } from '../../factory/lib/anti-slop'
import { buildAdversaryPrompt, CHECKLIST } from '../../factory/lib/adversary'
import { buildPrompt, priorRejectionLine, type FactoryTask } from '../../factory/lib/tasks'
import { judge, parsePatch } from '../../factory/lib/verify'
import type { CheckResult } from '../../factory/lib/checks'

const patch = (file: string, removed: string[], added: string[]) =>
  [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, '@@ -1 +1 @@', ...removed.map(l => `-${l}`), ...added.map(l => `+${l}`)].join('\n')
const diff = (file: string, added: string[], removed: string[] = []) => parsePatch(patch(file, removed, added))
const task = (over: Partial<FactoryTask> = {}): FactoryTask => ({
  kind: 'owner-requested', taskTier: 2, scoped: false, files: [], title: 't', objective: 'add a pricing page', evidence: '', verify: [], ...over,
})
const check = (name: CheckResult['name'], ok: boolean): CheckResult => ({ name, ok, output: '', durationMs: 0, timedOut: false })

describe('newLines', () => {
  it('drops lines the change only moved', () => {
    const d = diff('a.ts', ['const a: any = 1', 'const b = 2'], ['const a: any = 1'])
    expect(newLines(d, 'a.ts')).toEqual(['const b = 2'])
  })
})

describe('unjustifiedAny', () => {
  it('rejects a new any with no reason, quoting the line', () => {
    const v = unjustifiedAny(diff('src/a.ts', ['export function f(x: any) { return x }']))
    expect(v?.reason).toMatch(/uses `any` without a reason in src\/a\.ts \("export function f\(x: any\)/)
  })
  it('accepts an any with a reason on the line or the line above', () => {
    expect(unjustifiedAny(diff('src/a.ts', ['const raw = JSON.parse(s) as any // any: shape checked by zod below']))).toBeNull()
    expect(unjustifiedAny(diff('src/a.ts', ['// reason: third-party types are wrong upstream', 'const x: any = lib()']))).toBeNull()
  })
  it('ignores tests, declaration files, comments and moved lines', () => {
    expect(unjustifiedAny(diff('src/a.test.ts', ['const x: any = 1']))).toBeNull()
    expect(unjustifiedAny(diff('types/global.d.ts', ['declare const x: any']))).toBeNull()
    expect(unjustifiedAny(diff('src/a.ts', ['// we never use : any here']))).toBeNull()
    expect(unjustifiedAny(diff('src/a.ts', ['let y: any'], ['let y: any']))).toBeNull()
  })
  it('does not mistake words containing "any" for the type', () => {
    expect(unjustifiedAny(diff('src/a.ts', ['const company = anyway(many)']))).toBeNull()
  })
})

describe('chattyComments', () => {
  it(`rejects a change that adds several comments restating the code`, () => {
    const v = chattyComments(diff('src/a.ts', ['// Initialize the counter', 'let n = 0', '// Loop through the items', 'for (const i of items) n++', '// Return the result', 'return n']))
    expect(v?.reason).toMatch(/adds 3 comments that restate the code/)
  })
  it('allows one or two, and comments that say why', () => {
    expect(chattyComments(diff('src/a.ts', ['// Initialize the counter', 'let n = 0']))).toBeNull()
    expect(chattyComments(diff('src/a.ts', ['// Stripe retries webhooks, so this must be idempotent', '// Cap at 50: the API 400s above it', '// Kept for old clients until v3']))).toBeNull()
  })
  it("leaves section banners alone (some repos' house style)", () => {
    expect(chattyComments(diff('src/a.ts', ['// ========== Helpers ==========', '// ---------- links ----', '// ==========']))).toBeNull()
  })
})

describe('uiSlop', () => {
  it('rejects stock marketing copy on sight', () => {
    expect(uiSlop(diff('app/page.tsx', ['<h1>Supercharge your workflow with AI</h1>']))?.reason).toMatch(/stock marketing copy in app\/page\.tsx \("Supercharge your"\)/)
    expect(uiSlop(diff('app/page.tsx', ['<p>Lorem ipsum dolor sit amet</p>']))).not.toBeNull()
  })
  it('leaves copy alone outside UI files and in comments', () => {
    expect(uiSlop(diff('lib/copy.ts', ['const s = "supercharge your workflow"']))).toBeNull()
    expect(uiSlop(diff('app/page.tsx', ['// never write "supercharge your workflow"']))).toBeNull()
    expect(uiSlop(diff('app/page.tsx', ['{/* never write "supercharge your workflow" */}']))).toBeNull()
  })
  it('rejects repeated stock gradients but not one', () => {
    const g = '<div className="bg-gradient-to-r from-purple-500 to-blue-500">'
    expect(uiSlop(diff('app/a.tsx', [g]))).toBeNull()
    expect(uiSlop(diff('app/a.tsx', [g, g.replace('purple', 'indigo')]))?.reason).toMatch(/2 stock purple-blue gradients/)
  })
  it('rejects three identical stock cards', () => {
    const c = '<div className="rounded-xl shadow-lg border border-gray-200 p-6">'
    expect(uiSlop(diff('app/a.tsx', [c, c]))).toBeNull()
    expect(uiSlop(diff('app/a.tsx', [c, c, c]))?.reason).toMatch(/3 identical stock cards/)
  })
  it("counts Tailwind's default palette only when the repo has its own tokens", () => {
    const lines = ['bg-zinc-900', 'text-blue-500', 'border-gray-200', 'bg-slate-50', 'text-indigo-600'].map(c => `<p className="${c}">x</p>`)
    expect(uiSlop(diff('app/a.tsx', lines))).toBeNull()
    expect(uiSlop(diff('app/a.tsx', lines), { hasDesignTokens: true })?.reason).toMatch(/default palette 5 times/)
  })
})

describe('hasDesignTokens', () => {
  it('finds a tokens file, a Tailwind @theme block or colour custom properties', () => {
    expect(hasDesignTokens(['src/design-tokens.json'], () => null)).toBe(true)
    expect(hasDesignTokens(['app/globals.css'], () => '@import "tailwindcss";\n@theme { --color-ink: #111; }')).toBe(true)
    expect(hasDesignTokens(['app/globals.css'], () => ':root { --brand-red: #c00; }')).toBe(true)
    expect(hasDesignTokens(['app/globals.css'], () => 'body { margin: 0 }')).toBe(false)
  })
})

describe('the judge runs the anti-slop step', () => {
  const base = { task: task(), baseline: [check('test', true)], after: [check('test', true)] }
  it('rejects slop that passes every other rule, and can be switched off', () => {
    const d = diff('app/pricing/page.tsx', ['export default function P() { return <h1>Unlock the power of pricing</h1> }'])
    expect(judge({ ...base, diff: d }).reason).toMatch(/stock marketing copy/)
    expect(judge({ ...base, diff: d, antiSlop: false }).ok).toBe(true)
  })
  it('passes a plain change', () => {
    expect(antiSlop(diff('app/pricing/page.tsx', ['export default function P() { return <h1>Pricing</h1> }']))).toBeNull()
  })
})

describe('craft and polish in the reviewer and the builder', () => {
  it('the reviewer is asked about craft and polish', () => {
    expect(CHECKLIST.some(q => q.startsWith('Craft and polish'))).toBe(true)
    expect(buildAdversaryPrompt(task(), '+x')).toContain('Craft and polish')
  })
  it("the next tier's builder sees why the last attempt was rejected", () => {
    const t = task({ kind: 'fix-types', objective: 'fix types', evidence: 'a.ts(1,1): error TS1: x', verify: ['typecheck'] })
    expect(buildPrompt(t, 'M1', null, [], 'o/r', 'adds stock marketing copy in app/page.tsx')).toContain(priorRejectionLine('adds stock marketing copy in app/page.tsx'))
    expect(buildPrompt(t, 'M1', null, [], 'o/r')).not.toContain('previous attempt')
    expect(buildPrompt(t, 'M1', null, [])).toContain('design tokens')
  })
})
