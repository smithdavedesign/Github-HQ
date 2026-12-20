# Keeping slop out of the factory

Adopted 2026-12-20 from the AI factory upgrade spec, which drew on Dex Horthy's talk "12 Rules for a Software Factory
That Doesn't Ship Slop" (AI Engineer Code Summit 2026), the No AI Slop Manifesto (slopmanifesto.com),
dmmulroy/anti-slop and miqdadbadjuber/anti-slop, SlopCodeBench, and recent writing on agent harnesses.

Slop, in the manifesto's words: "when we put less effort into producing something than we ask the consumer to spend
understanding it." The cost of producing a big PR is near zero; the cost of reviewing it isn't. So the factory spends
human attention where it changes the result, and lets checks catch everything they can.

## What's in place

| Practice | Where | Status |
| --- | --- | --- |
| Review by stakes: PRs touching schema, sign-in, payments, env files or secrets wait for the owner | RepoHQ factory (`autonomy.highStakesPatterns`, `factory/lib/automerge.ts`); idea-factory (`policy.autonomy.highStakesPatterns`, live products only) | Merged 2026-12-20 |
| Agents own the code: reuse before rewriting, delete dead code | Factory task rules (`factory/lib/tasks.ts`); idea-factory build prompts (`lib/craft.js`); Botchelor `AGENTS.md` | Merged 2026-12-20 |
| Twice, then a guardrail | `GUARDRAILS.md` in RepoHQ and Botchelor; idea-factory builds keep the product's `GUARDRAILS.md` | Merged 2026-12-20 |
| Check the work against the spec before stopping | idea-factory build prompts | Merged 2026-12-20 |
| Anti-slop lint | Botchelor: dmmulroy/anti-slop's Oxlint rules, vendored, at `warn` | Merged 2026-12-20 |
| Anti-slop rules for pages and copy | idea-factory go-live and growth builds (`lib/craft.js`) | Merged 2026-12-20 |
| Say when an agent wrote it | `agent-written` label on every factory and pipeline PR | Merged 2026-12-20 |
| One-page plan for risky changes on live products | idea-factory growth builds write `docs/plans/<date>-<name>.html`; the PR waits for the owner | Merged 2026-12-20 |

## Second round (2026-12-20)

From OpenClaw's review of the same talk, the four pieces the first round didn't cover:

- **Anti-slop step in the factory judge** (`factory/lib/anti-slop.ts`, called from `judge()` in
  `factory/lib/verify.ts`). It runs after the integrity rules and before the adversarial reviewer, on the lines a change
  adds (lines it only moved don't count), and rejects:
  - `any` in source without a reason next to it (`// any: <why>`); suppression comments were already rejected;
  - three or more comments that restate the code (section banners are left alone: Botchelor uses them as house style);
  - stock marketing copy in UI files ("supercharge your…", "unlock the power of…", lorem ipsum);
  - two or more stock purple-blue gradients, or three identical rounded-shadow-gray-border cards;
  - in a repo with its own design tokens (a Tailwind `@theme` block, colour custom properties or a tokens file),
    five or more uses of Tailwind's default palette.
  `"judge": { "antiSlop": false }` in `factory/factory.config.json` turns it off.
- **Rejections go back to the builder.** When a tier's attempt is rejected, the next tier's prompt says why
  (`priorRejectionLine` in `factory/lib/tasks.ts`), so the escalation fixes that instead of repeating it.
- **Craft and polish** is a question on the adversarial reviewer's checklist (`factory/lib/adversary.ts`), with the
  offending line quoted as evidence like every other issue.
- **Builders are told up front**: one task rule covers typing, comments and the UI rules above.

The same rules run in idea-factory's builds (`lib/slop-scan.js`, with one repair round) and in Botchelor's lint.

## Parked items, built (2026-12-20)

- **Lint for RepoHQ's own code** (`eslint-rules/anti-slop.mjs`, loaded in `eslint.config.mjs`). Four local ESLint
  rules, no new package: no `@ts-ignore` or `@ts-nocheck` (`@ts-expect-error` needs its reason), every explicit
  `any` needs a `// any: <why>` next to it, no comments that restate the next line, no stock marketing copy in JSX.
  All at `error`, since `npm run lint` allows no warnings; the six existing `any` uses were typed or explained.
- **Erosion scorecard** (`factory/lib/erosion.ts`). On each repo's first cycle of the week, the factory reads the
  fresh clone and records an `erosion` ledger entry: source files and lines, the largest files, functions over 80
  lines, repeated 6-line blocks, files over 500 lines, and lines added and deleted that week. The score is long
  functions + duplicated blocks + large files. The morning report's Architect section shows each repo's score and
  change, and when a repo gets worse two weeks running it gives the refactor request to paste into Agent HQ (which
  runs it as an owner request). Each scorecard is also written to the `code_erosion` table (the last 8 weeks
  on every run, so missed weeks fill in), and the repo page's Overview shows a Code health card: the score, the
  change from last week, a sparkline, the three counts, the worst spots, and a warning when it got worse two weeks
  running. The table comes from `npm run factory:migrate` (`factory/sql/0006_code_erosion.sql`); until then the
  card stays hidden and the factory's write is skipped quietly.
- **Incidents start a fix PR.** `red-ci` is at `pr` in `factory/factory.config.json`: a workflow that's red on a
  base branch (Botchelor's scheduled smoke-live when the live site breaks, for one) gets a proposed fix PR, guarded
  by the red-ci oracle (that workflow passes on the PR), review by stakes and auto-revert. Set it back to `report`
  for investigations only.
- **Failed runs become test cases** (`factory/lib/eval-candidates.ts`). The morning report's QA section lists the
  last 14 days' changes the judge passed that turned out wrong (merges auto-reverted, PRs the owner closed), each
  with the `npm run factory:judge-fixture` command that makes it a regression fixture. Adding one stays the owner's
  call, since it fails CI until the judge learns to reject that change.
- **PRs link to their session.** Every factory PR's Provenance names its ledger attempt and run, where the
  transcript and judge inputs are kept, and the command to turn it into a test case (`sessionLine` in
  `factory/lib/pr.ts`). idea-factory's pipeline PRs do the same.

## Next steps (designed, not built)

Nothing parked is left. New proposals start in the spec.
