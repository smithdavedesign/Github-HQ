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

## Next steps (designed, not built)

- **Anti-slop lint for RepoHQ's own code.** RepoHQ lints with ESLint (`eslint-config-next`). Options: add Factory's
  open-source ESLint plugin (Factory-AI/eslint-plugin), or move to Oxlint with Cloudflare's config plus the anti-slop
  rules, as Botchelor does. Start at `warn` and promote rules one at a time. (The factory judge above already checks
  what the factory writes.)
- **Erosion scorecard.** SlopCodeBench shows agents re-implement code they already wrote, avoid libraries, rarely
  delete and pile up complexity. A weekly factory job per live repo would record: the largest files and functions,
  functions over a complexity threshold, duplicated blocks, dead code and unused exports (knip), and lines added
  against lines deleted over the week. RepoHQ shows the trend per repo, and the factory opens a refactor task when a
  repo gets worse two weeks running. Needs: a sensor in `factory/lib/sensors.ts`, a ledger entry type, a column or
  table for the trend, and a repo page section.
- **Incidents start a fix PR.** The factory already investigates red CI on a base branch (`red-ci`, at `report`
  since Phase 78), and Botchelor's scheduled `smoke-live` workflow turns its main branch red when the live site
  breaks. Promoting `red-ci` to `pr` in `factory/factory.config.json` (`"capabilities": { "red-ci": "pr" }`) would turn
  those investigations into proposed fixes, which review by stakes and auto-revert still guard. It's the owner's
  call when the investigations have earned it.
- **Failed runs become eval cases.** A failed factory attempt or pipeline build could be saved as a fixture in
  `factory/judge-fixtures/` so later runs are checked against it.
