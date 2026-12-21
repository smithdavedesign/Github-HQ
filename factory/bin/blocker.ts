/**
 * The owner's side of blockers that age out (factory/lib/blockers.ts): see what the morning report is carrying,
 * and drop one so it stops being shown.
 *   npm run factory:blocker -- list                      # every blocker the last report saw, oldest first
 *   npm run factory:blocker -- drop "<key>" [reason]     # stop showing it (until it recovers and fails again)
 *   npm run factory:blocker -- keep "<key>"              # take a drop back
 * Dropping hides a blocker from the report; it doesn't stop the check or fix anything.
 */
import { loadConfig } from '../lib/config'
import { readBlockerState, writeBlockerState } from '../lib/blockers'

const [cmd, key, ...rest] = process.argv.slice(2)
const cfg = loadConfig()
const state = readBlockerState(cfg.home)
const days = (iso: string) => Math.floor((Date.now() - Date.parse(iso)) / 86_400_000)

if (cmd === 'list' || !cmd) {
  const keys = Object.keys(state.seen).sort((a, b) => state.seen[a]!.localeCompare(state.seen[b]!))
  if (!keys.length) console.log('No blockers on record (the morning report writes them).')
  for (const k of keys) console.log(`${String(days(state.seen[k]!)).padStart(3)}d  ${k}${state.dropped[k] ? `  (dropped${state.dropped[k]!.reason ? `: ${state.dropped[k]!.reason}` : ''})` : state.asked[k] ? `  (asked ${days(state.asked[k]!)}d)` : ''}`)
} else if (cmd === 'drop' && key) {
  if (!state.seen[key]) { console.error(`No blocker "${key}" on record. Known: npm run factory:blocker -- list`); process.exit(1) }
  state.dropped[key] = { at: new Date().toISOString(), ...(rest.length ? { reason: rest.join(' ') } : {}) }
  writeBlockerState(cfg.home, state)
  console.log(`Dropped ${key}: the report stops showing it until it recovers and fails again.`)
} else if (cmd === 'keep' && key) {
  delete state.dropped[key]
  writeBlockerState(cfg.home, state)
  console.log(`${key} is shown again.`)
} else {
  console.error('usage: factory:blocker -- list | drop "<key>" [reason] | keep "<key>"')
  process.exit(1)
}
