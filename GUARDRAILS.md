# Guardrails

When the same mistake shows up twice (in review, in a failed run, in an incident), it becomes a check instead of a
comment: a lint rule, a test, a hook or a CI step. Anything a linter, type checker or automated check can catch, we
let it catch. (No AI Slop Manifesto, adopted 2026-12-20; see [docs/anti-slop.md](docs/anti-slop.md).)

One line per guardrail, newest first.

| Date | What kept happening | Check that catches it now | Came from |
| --- | --- | --- | --- |
| 2026-12-20 | Agent PRs that change a schema, sign-in, payments or secrets merged as easily as a copy fix | `autonomy.highStakesPatterns` in `factory/factory.config.json`, `highStakesTouched` in `factory/lib/automerge.ts` | AI factory upgrade spec |
