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
  const spans = agents.filter(a => a.startedAt && a.durationMs).map(a => [a.startedAt, a.startedAt + a.durationMs, a])
  if (!spans.length) {
    console.log(`${run.workflowName}: no finished agents`)
    continue
  }
  // Time spent at each width, and who worked while nobody else did. At one moment, ends come before starts.
  const at = new Map(), lone = new Map(), busy = new Set()
  let last = null
  for (const [t, step, a] of spans.flatMap(([s, e, a]) => [[s, 1, a], [e, -1, a]]).sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    if (last !== null && busy.size) at.set(busy.size, (at.get(busy.size) || 0) + t - last)
    if (last !== null && busy.size === 1) for (const { label = 'an agent without a name' } of busy) lone.set(label, (lone.get(label) || 0) + t - last)
    if (step > 0) busy.add(a); else busy.delete(a)
    last = t
  }
  const most = [...lone].filter(([, ms]) => ms >= 60000).sort((a, b) => b[1] - a[1]).slice(0, 3)
  const total = [...at.values()].reduce((a, b) => a + b, 0)
  const mean = [...at].reduce((sum, [n, ms]) => sum + n * ms, 0) / total
  const cut = agents.length - spans.length
  console.log(`${run.workflowName}: ${spans.length} agents in ${Math.round(total / 60000)} minutes, ${mean.toFixed(1)} at once on average, ` +
    `${Math.max(...at.keys())} at most, one alone for ${Math.round((at.get(1) || 0) / total * 100)}% of the time` +
    (most.length ? `, longest alone: ${most.map(([label, ms]) => `${label} (${(ms / 60000).toFixed(1)} minutes)`).join(', ')}` : '') +
    (cut ? ` (${cut} more did not finish and are not counted, so these figures are too low)` : ''))
}
