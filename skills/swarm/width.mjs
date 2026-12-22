// How many agents of a finished run really worked at once: node width.mjs <wf_*.json> [...]
// The records are in ~/.claude/projects/<project>/<session id>/workflows/.
import { readFileSync } from 'node:fs'

const paths = process.argv.slice(2)
if (!paths.length) {
  console.error('usage: node width.mjs <wf_*.json> [...]')
  process.exit(2)
}
for (const p of paths) {
  const run = JSON.parse(readFileSync(p, 'utf8'))
  const agents = (run.workflowProgress || []).filter(a => a.type === 'workflow_agent')
  const spans = agents.filter(a => a.startedAt && a.durationMs).map(a => [a.startedAt, a.startedAt + a.durationMs])
  if (!spans.length) {
    console.log(`${run.workflowName}: no finished agents`)
    continue
  }
  // Time spent at each width. At one moment, ends come before starts.
  const at = new Map()
  let now = 0, last = null
  for (const [t, step] of spans.flatMap(([s, e]) => [[s, 1], [e, -1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    if (last !== null && now) at.set(now, (at.get(now) || 0) + t - last)
    now += step
    last = t
  }
  const total = [...at.values()].reduce((a, b) => a + b, 0)
  const mean = [...at].reduce((sum, [n, ms]) => sum + n * ms, 0) / total
  const cut = agents.length - spans.length
  console.log(`${run.workflowName}: ${spans.length} agents in ${Math.round(total / 60000)} minutes, ${mean.toFixed(1)} at once on average, ` +
    `${Math.max(...at.keys())} at most, one alone for ${Math.round((at.get(1) || 0) / total * 100)}% of the time` +
    (cut ? ` (${cut} more did not finish and are not counted, so these figures are too low)` : ''))
}
