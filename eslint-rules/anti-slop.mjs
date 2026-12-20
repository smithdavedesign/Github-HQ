/**
 * RepoHQ's own anti-slop lint rules (2026-12-20, the AI factory upgrade spec's parked items). They hold this repo's
 * code to what the factory judge (factory/lib/anti-slop.ts) holds factory changes to, without adding a package:
 * plain ESLint rules, loaded from eslint.config.mjs. Every rule is at `error` because `npm run lint` allows no
 * warnings; none of them fired on the code when they were added.
 */

/** `@ts-ignore` and `@ts-nocheck` always; `@ts-expect-error` only without a reason after it. */
const SUPPRESSION = /^\s*@ts-(?:ignore|nocheck)\b|^\s*@ts-expect-error(?!\s*(?:-|:)?\s*\S{3,})/

/** A reason on the line or the one above: "// any: <why>", "// reason: …", "// SAFETY: …". */
const JUSTIFIED = /(?:\/\/|\/\*)\s*(?:any|reason|why|safety|because)\b\s*[:-]?\s*\S{3,}/i

/** Comments that narrate the next line instead of saying why. */
const NARRATING = new RegExp(String.raw`^\s*\*?\s*(?:` + [
  'initiali[sz]e (?:the |a |an )?\\w+$',
  'import (?:the |necessary |required )?(?:modules|dependencies|libraries|packages|react|components)',
  'define (?:the |a |an )?(?:function|variable|constant|component|interface|type|props)$',
  'create (?:a |an |the )?new \\w+$',
  'set (?:the |up the )?(?:variable|state|value)$',
  'return (?:the )?(?:result|value|response|component|data|jsx)$',
  'call (?:the )?(?:function|api|method)$',
  '(?:loop|iterate) (?:through|over) (?:the |each |all )?\\w+$',
  'increment (?:the )?\\w+$',
  'export (?:the )?(?:component|function|module|default)$',
  'main (?:function|component|logic)$',
  'helper functions?$',
  'end of (?:function|file|component|loop)$',
  '(?:render|return) (?:the )?(?:ui|jsx|component|markup)$',
].join('|') + ')', 'i')

/** Marketing copy that marks a page as template output. */
const STOCK_COPY = new RegExp([
  'welcome to the future of', 'supercharge your', 'unlock the (?:power|potential) of', 'revolutioni[sz]e (?:the way|your)',
  'take your \\w+ to the next level', 'seamless(?:ly)? integrat', 'next[- ]gen(?:eration)? \\w+ platform', 'game[- ]chang(?:er|ing)',
  'cutting[- ]edge solution', 'empower(?:s|ing)? (?:you|your|teams|businesses) to', 'elevate your', 'lorem ipsum',
  'trusted by (?:thousands|millions|leading)',
].join('|'), 'i')

const noTsSuppression = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow @ts-ignore and @ts-nocheck, and @ts-expect-error without a reason.' },
    messages: { suppression: 'Fix the type error instead. If it truly cannot be fixed, use `@ts-expect-error <why>`.' },
    schema: [],
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (SUPPRESSION.test(comment.value)) context.report({ loc: comment.loc, messageId: 'suppression' })
        }
      },
    }
  },
}

const noUnexplainedAny = {
  meta: {
    type: 'problem',
    docs: { description: 'Require a written reason next to every explicit `any`.' },
    messages: { any: 'Type this, or add "// any: <why>" on this line or the one above.' },
    schema: [],
  },
  create(context) {
    const lines = context.sourceCode.lines
    return {
      TSAnyKeyword(node) {
        const at = node.loc.start.line
        if (JUSTIFIED.test(lines[at - 1] ?? '') || JUSTIFIED.test(lines[at - 2] ?? '')) return
        context.report({ node, messageId: 'any' })
      },
    }
  },
}

const noNarratingComment = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Disallow comments that restate the next line.' },
    messages: { narrating: 'This comment restates the code. Say why, or delete it.' },
    schema: [],
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          const first = comment.value.split('\n').find(line => line.trim().length > 0) ?? ''
          if (NARRATING.test(first.trim())) context.report({ loc: comment.loc, messageId: 'narrating' })
        }
      },
    }
  },
}

const inJsx = node => node.parent?.type === 'JSXAttribute' || node.parent?.type === 'JSXExpressionContainer'

const noStockCopy = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Disallow stock AI marketing copy in what visitors read.' },
    messages: { stockCopy: 'Stock marketing copy ("{{phrase}}"). Say what RepoHQ does in plain words.' },
    schema: [],
  },
  create(context) {
    const check = (node, text) => {
      const hit = STOCK_COPY.exec(text)
      if (hit) context.report({ node, messageId: 'stockCopy', data: { phrase: hit[0] } })
    }
    return {
      JSXText: node => check(node, node.value),
      Literal: node => { if (inJsx(node)) check(node, String(node.value)) },
    }
  },
}

const antiSlopPlugin = {
  meta: { name: 'anti-slop' },
  rules: {
    'no-ts-suppression': noTsSuppression,
    'no-unexplained-any': noUnexplainedAny,
    'no-narrating-comment': noNarratingComment,
    'no-stock-copy': noStockCopy,
  },
}

export default antiSlopPlugin
