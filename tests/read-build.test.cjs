// Runs read-build.js with stand-in agents, at no cost: node tests/read-build.test.cjs
const fs = require('fs'), assert = require('assert'), src = fs.readFileSync(require('path').join(__dirname, '..', 'skills', 'swarm', 'read-build.js'), 'utf8').replace('export const meta', 'const meta')
const F = (async () => {}).constructor
// What comes back from parallel() in a real run is a copy: lists and plain objects keep their form, but a Map or a Set comes as an empty
// object, a function not at all, and nothing is the same object as before (seen in a run of 2026-12-23).
const copied = (v, seen = new Map()) => {
  if (v === null || typeof v !== 'object') return typeof v === 'function' ? undefined : v
  if (seen.has(v)) return seen.get(v)
  const out = Array.isArray(v) ? [] : {}
  seen.set(v, out)
  for (const k of Object.keys(v)) if (typeof v[k] !== 'function') out[k] = copied(v[k], seen)
  return out
}
const run = async (args, answer, types = true) => {
  const calls = [], logs = []
  const agent = async (prompt, opts) => { if (opts.agentType && !types) throw new Error(`agent({agentType}): agent type '${opts.agentType}' not found. Available agents: claude`); assert(opts.model && opts.effort && opts.schema && opts.label); assert(!calls.some(c => c.label === opts.label), 'twice ' + opts.label); assert(!/undefined|\[object|NaN/.test(prompt), /.{60}(undefined|\[object|NaN)/.exec(prompt)); const c = { label: opts.label, prompt, opts }; calls.push(c); await null; const a = answer(c); if (a instanceof Error) throw a; return a }
  const parallel = async ts => copied(await Promise.all(ts.map(t => t().catch(() => null))))
  const pipeline = (items, ...st) => Promise.all(items.map(async (it, i) => { let r = it; try { for (const s of st) r = await s(r, it, i); return r } catch (e) { logs.push('threw ' + e.message); return null } }))
  const r = await new F('agent', 'parallel', 'pipeline', 'log', 'phase', 'args', src)(agent, parallel, pipeline, m => logs.push(m), () => {}, args)
  return { r, calls, logs }
}
const A = { folder: 'C:/k', head: 'h', base: 'b', repo: 'r', plan: ['p.md'], known: ['k1'], pieces: [{ id: 'a', title: 'A', files: ['a.py'], critical: true }, { id: 'b', title: 'B', files: ['b.py'], critical: false, look: 'the joins', earlier: [{ severity: 'high', file: 'b.py', line: 3, problem: 'OLD', fix: 'x' }] }, { id: 'c', title: 'C', files: ['c.py'], critical: true }] }
const f = (file, n = 1) => Array.from({ length: n }, (_, i) => ({ severity: 'medium', file: i ? file : 'C:\\k\\' + file, also_files: file === 'a.py' ? ['/c/k/host/x.py:41', 'a.py'] : [], line: i, problem: 'P' + i, evidence: 'e', shows: 's', fix: 'x' }))
const ids = c => [...c.prompt.matchAll(/^- id (\S+) \[/gm)].map(m => m[1])
;(async () => {
  let x = await run(A, c => c.label.startsWith('read a') ? { findings: f('a.py', 3), count: 3, covered: 'all' } : c.label.startsWith('read b') ? { findings: f('b.py', 2), count: 2, covered: 'all' } : c.label.startsWith('read') ? { findings: [], count: 0, covered: 'c' }
    : { verdicts: ids(c).map(id => ({ id, real: !/\.[23]$/.test(id), severity: 'low', reason: 'r', ...(id === 'a.1' ? { better_fix: 'BETTER', fix_breaks: 'BREAKS' } : {}) })) })
  assert.deepEqual(x.calls.map(c => c.label).sort(), ['read a', 'read b', 'read c', 'test a', 'test b'])
  { const p = l => x.calls.find(c => c.label === l).prompt; assert(p('read b').includes('Your view, across several parts: B. the joins') && p('read b').includes('OLD') && p('read b').includes('At most 9')); assert(p('read a').includes('Your part: a') && !p('read a').includes('earlier reviewer') && p('read a').includes('At most 8')) }
  assert.deepEqual(x.r.pieces.map(p => p.findings.map(g => g.confirmed)), [[true, false, false], [true, false], []]); assert.deepEqual([x.r.not_read, x.r.not_judged, x.r.stopped], [[], [], false]); assert(!x.logs.some(l => /threw/.test(l)))
  assert.deepEqual(x.r.findings.map(f => [f.severity, f.file, f.also_files, Boolean(f.critical), f.problem]), [['low', 'a.py', ['host/x.py'], true, '(a.1) P0'], ['low', 'b.py', [], false, '(b.1) P0']])
  assert(x.r.findings[0].fix === 'x A better way, by the agent that tested it: BETTER Watch out: BREAKS' && x.r.findings[1].fix === 'x')
  // The questions of a build are views, over the files that are given.
  { const q = await run({ ...A, pieces: undefined, questions: [{ id: 'one', question: 'ONE SIDE', follow: 'GO THERE' }], files: ['p.sh', 'q.py'] }, c => c.label.startsWith('read') ? { findings: f('p.sh'), count: 1, covered: '' } : { verdicts: ids(c).map(id => ({ id, real: true, severity: 'high', reason: 'r' })) })
    assert(q.calls[0].prompt.includes('Your view, across several parts: ONE SIDE. GO THERE\nThe files: p.sh, q.py')); assert.deepEqual(q.r.findings.map(g => [g.severity, g.critical, g.problem]), [['high', true, '(one.1) P0']])
    await assert.rejects(run({ ...A, questions: [], pieces: undefined }, () => null), /"files" is missing/); await assert.rejects(run({ ...A, pieces: undefined }, () => null), /"pieces" is missing/) }
  x = await run(A, c => c.label.startsWith('read a') ? { findings: [], count: 4, covered: '' } : c.label.startsWith('read') ? null : { verdicts: [] }); assert(x.calls.some(c => c.label === 'read a once more')); assert.deepEqual(x.r.not_read, ['b', 'c'])
  x = await run({ ...A, pieces: Array.from({ length: 30 }, (_, i) => ({ id: 'p' + i, title: 't', files: ['f'], critical: false })) }, () => new Error('limit')); assert(x.r.stopped && x.r.not_read.length === 30)
  // Small agents only with the files of the rules, and never in a session that does not know them.
  const good = c => c.label.startsWith('read') ? { findings: [], count: 0, covered: 'c' } : { verdicts: [] }
  assert((await run(A, good)).calls.every(c => !c.opts.agentType && c.opts.model === 'opus'))
  const ruled = await run({ ...A, rule_files: ['R.md'], model: 'fable' }, good), old = await run({ ...A, rule_files: ['R.md'] }, good, false)
  assert(ruled.calls.every(c => c.opts.agentType === 'swarm:reader' && c.opts.model === 'fable' && c.prompt.includes('R.md'))); assert.equal(old.calls.length, 3); assert(old.calls.every(c => !c.opts.agentType)); assert.deepEqual(old.r.not_read, []); assert.equal(old.logs.filter(l => /does not know the agent type/.test(l)).length, 1)
  console.log('the reading script holds;', x.calls.length, 'calls before it stopped at the limit')
})().catch(e => { console.error(e); process.exit(1) })
