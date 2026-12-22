// Runs swarm-build.js with stand-in agents on a clock of its own, at no cost: node tests/swarm-build.test.cjs
// It checks what the script promises: no two agents change one file at the same time, builders start together,
// and a run in which something is missing never says it is clean.
const fs = require('fs')
const assert = require('assert')
const src = fs.readFileSync(require('path').join(__dirname, '..', 'skills', 'swarm', 'swarm-build.js'), 'utf8').replace('export const meta', 'const meta')
const AsyncFunction = (async () => {}).constructor
const FILES = { contract: 9, build: 7, review: 4, check: 3, fix: 4, commit: 1 }

async function run(args, answer, cap = 16) {
  let now = 0, busy = 0, waiting = [], timers = []
  const calls = [], editing = new Map(), logs = []
  // The script turns an agent's error into "no answer", so what a call does wrong is kept here and looked at after the run.
  const wrong = []
  const must = (ok, what) => { if (!ok) wrong.push(what) }
  let peak = 0, peakBuild = 0
  const next = () => { while (busy < cap && waiting.length) { busy++; waiting.shift()() } }
  const agent = async (prompt, opts) => {
    must(opts.model && opts.effort && opts.label && opts.schema, `a call without model, effort, label or schema: ${opts.label}`)
    must(!calls.some(c => c.label === opts.label), `label used twice: ${opts.label}`)
    const kind = opts.label.split(' ')[0]
    const c = { label: opts.label, kind, prompt, opts }
    calls.push(c)
    await new Promise(r => { waiting.push(r); next() })
    c.start = now
    peak = Math.max(peak, busy)
    const writes = (kind === 'build' || kind === 'fix') ? /^Your files, and yours alone: (.*)$/m.exec(prompt)[1].split(', ').map(f => f.toLowerCase()) : kind === 'commit' || opts.label.startsWith('contract') ? ['*'] : []
    for (const f of writes) {
      must(!editing.has(f) && !(f === '*' ? editing.size : editing.has('*')), `${opts.label} and ${editing.get(f) || [...editing.values()]} change ${f} at the same time`)
      editing.set(f, opts.label)
    }
    peakBuild = Math.max(peakBuild, calls.filter(x => x.kind === 'build' && x.start !== undefined && x.end === undefined).length)
    await new Promise(r => timers.push({ at: now + (FILES[kind] || 4) * (1 + (calls.length % 5) / 5), r }))
    c.end = now
    writes.forEach(f => editing.delete(f))
    busy--; next()
    const a = answer(c)
    if (a instanceof Error) throw a
    return a === undefined ? fallback(c) : a
  }
  const fallback = c => {
    if (c.kind === 'build') return { built: true, summary: 's', plan_differences: [], open_items: [], outside: [] }
    if (c.kind === 'review' || c.label.startsWith('check contract')) return { findings: [], covered: 'c' }
    if (c.kind === 'check') return { verdicts: [...c.prompt.matchAll(/^- id (\S+)/gm)].map(m => ({ id: m[1], real: true, reason: 'r' })) }
    if (c.kind === 'fix') return { results: [...c.prompt.matchAll(/^- id (\S+)/gm)].map(m => ({ id: m[1], outcome: 'fixed', note: 'n' })), files: [], outside: [] }
    if (c.kind === 'commit') return { committed: true, branch: 'b', head: 'h2', left: [], changed: [], note: '' }
    throw new Error('no answer for ' + c.label)
  }
  const parallel = ts => Promise.all(ts.map(async t => { try { return await t() } catch (e) { return null } }))
  let result, failed, over = false
  new AsyncFunction('agent', 'parallel', 'log', 'phase', 'args', src)(agent, parallel, m => logs.push(m), () => {}, args).then(r => { result = r; over = true }, e => { failed = e; over = true })
  while (!over) {
    for (let i = 0; i < 40; i++) await null
    await new Promise(setImmediate)
    if (over || !timers.length) { if (!over && !waiting.length && !timers.length) await new Promise(setImmediate); if (!over && !timers.length) throw new Error('the run stands still'); continue }
    timers.sort((a, b) => a.at - b.at)
    const t = timers.shift(); now = t.at; t.r()
  }
  if (failed) throw failed
  assert.deepEqual(wrong, [])
  return { result, calls, logs, minutes: now, peak, peakBuild }
}

const ARGS = { id: 'T', plan: 'p.md', folder: 'C:/w/t', branch: 'b', base: 'h0', model: 'm1', light_model: 'm2' }
const piece = (i, more = {}) => ({ id: `p${i}`, title: `t${i}`, files: [`src/f${i}.ts`], work: `w${i}`, critical: false, size: 1 + (i % 3), needs: [], ...more })
const contract = pieces => ({ head: 'h1', summary: 'c', files: ['src/types.ts'], pieces })
const finding = (file, more = {}) => ({ severity: 'medium', file, problem: `wrong in ${file}`, evidence: 'e', fix: 'x', ...more })
const CHECK = (findings = [], more = {}) => ({ ran: true, passed: !findings.length, command: 'x', output: 'o', left_out: [], findings, ...more })
const N = (n, f = () => ({})) => Array.from({ length: n }, (_, i) => piece(i + 1, f(i + 1)))
const cases = {
  'twenty free pieces: sixteen builders at once, a clean end': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract(N(20)) : undefined)
    assert.equal(r.result.clean, true); assert.equal(r.peakBuild, 16); assert.equal(r.result.pieces.length, 20)
  },
  'findings in half the pieces are checked, fixed and reviewed again': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract(N(20)) : /^review p\d*[02468]$/.test(c.label) ? { findings: [finding(`src/f${c.label.slice(8)}.ts`)], covered: '' } : undefined)
    assert.equal(r.result.clean, true); assert.equal(r.result.fixes.length, 10); assert.equal(r.calls.filter(c => c.label.startsWith('review fix')).length, 10)
  },
  'a file in two pieces gets one builder, however its path is written': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract([piece(1), piece(2, { files: ['./src/F1.ts', 'src/f2.ts'] }), piece(3, { files: ['C:\\w\\t\\src\\f2.ts'], needs: ['p1'] }), piece(4, { needs: ['p3'] })]) : undefined)
    assert.deepEqual(r.result.pieces.map(p => p.id).sort(), ['p1+p2+p3', 'p4']); assert.equal(r.result.clean, true)
  },
  'pieces that need each other, and a need that does not exist, do not stop the run': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract([piece(1, { needs: ['p2'] }), piece(2, { needs: ['p3'] }), piece(3, { needs: ['p1', 'gone'] })]) : undefined)
    assert.equal(r.result.clean, true); assert.equal(r.result.pieces.length, 3)
  },
  'a needed piece is built first': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract([piece(1, { needs: ['p2'] }), piece(2)]) : undefined)
    const at = l => r.calls.find(c => c.label === l)
    assert(at('build p1').start >= at('build p2').end)
  },
  'a change asked for in another file waits for the joins and is made there': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract(N(6)) : c.label === 'build p1' ? { built: true, summary: '', plan_differences: [], open_items: [], outside: [finding('src/f2.ts'), finding('src/types.ts')] } : c.label === 'review p3' ? { findings: [finding('src/f3.ts', { also_files: ['src/f4.ts'] })], covered: '' } : undefined)
    const fixes = r.calls.filter(c => c.kind === 'fix')
    assert.equal(r.result.clean, true); assert.equal(fixes.length, 3); assert(fixes.every(f => f.label.startsWith('fix j1.')))
    assert(fixes.every(f => f.start >= Math.max(...r.calls.filter(c => c.kind === 'build').map(c => c.end))))
  },
  'a fix that asks for another file gets a second round': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract(N(3)) : c.label === 'review tests' ? { findings: [finding('src/f1.ts')], covered: '' } : c.label === 'fix j1.1 r1' ? { results: [{ id: 'j1.1.1.1', outcome: 'outside', note: '' }], files: [], outside: [finding('src/f2.ts')] } : undefined)
    assert(r.calls.some(c => c.label === 'fix j2.1 r1')); assert.equal(r.result.clean, true)
  },
  'a piece that is never built: not clean, the joins are not called reviewed': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract([piece(1), piece(2, { needs: ['p1'] }), piece(3)]) : c.label.startsWith('build p1') ? null : undefined)
    assert.equal(r.result.clean, false); assert.deepEqual(r.result.not_built.sort(), ['p1', 'p2']); assert(r.result.not_reviewed.includes('the joins between the pieces')); assert(r.calls.some(c => c.kind === 'commit'))
  },
  'a builder that reports "not built" gets a second one': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract(N(2)) : c.label === 'build p1' ? { built: false, summary: '', plan_differences: [], open_items: [], outside: [] } : undefined)
    assert(r.calls.some(c => c.label === 'build p1 second')); assert.equal(r.result.clean, true)
  },
  'the usage limit ends every checker: the finding goes to the fixer, marked, and is not refuted': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract(N(2)) : c.label === 'review p1' ? { findings: [finding('src/f1.ts')], covered: '' } : c.label.startsWith('check p1') ? new Error('limit') : undefined)
    assert.equal(r.result.refuted.length, 0); assert(r.calls.find(c => c.label === 'fix p1 r1').prompt.includes('too few answered'))
  },
  'the usage limit ends everything after the build: not clean, and it says what is missing': async () => {
    let built = 0
    const r = await run(ARGS, c => { if (c.label === 'contract T') return contract(N(4)); if (c.kind === 'build') { built++; return undefined } return new Error('limit') })
    assert.equal(built, 4); assert.deepEqual(r.result.not_built, []); assert.equal(r.result.clean, false); assert.equal(r.result.committed, false); assert(r.result.not_reviewed.length >= 4)
  },
  'the reviewer of a fix gives no answer: not clean': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract(N(2)) : c.label === 'review p1' ? { findings: [finding('src/f1.ts')], covered: '' } : c.label.startsWith('review fix') ? null : undefined)
    assert.equal(r.result.clean, false); assert.equal(r.result.not_reviewed.length, 1)
  },
  'two of three checkers refute: dropped; a low finding gets one checker, three on a critical piece': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract([piece(1), piece(2), piece(3, { critical: true })])
      : /^review p\d$/.test(c.label) ? { findings: [finding(`src/f${c.label.slice(8)}.ts`, { severity: c.label === 'review p1' ? 'medium' : 'low' })], covered: '' }
      : /^check p1 r1 (code|plan)$/.test(c.label) ? { verdicts: [{ id: 'p1.1.1', real: false, reason: '' }] } : undefined)
    const checks = p => r.calls.filter(c => c.label.startsWith(`check ${p} `)).length
    assert.equal(r.result.refuted.length, 1); assert.deepEqual([checks('p1'), checks('p2'), checks('p3')], [3, 1, 3])
    assert.equal(r.calls.find(c => c.label === 'build p3').opts.effort, 'high')
  },
  'findings that never end stop after three rounds and stay open': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract(N(2)) : /^review (p1|fix p1)/.test(c.label) ? { findings: [finding('src/f1.ts')], covered: '' } : undefined)
    assert.equal(r.calls.filter(c => c.label.startsWith('fix p1')).length, 3); assert.equal(r.result.still_open.length, 1); assert.equal(r.result.clean, false)
  },
  'a file changed without an owner, a file left behind, or the wrong branch: not clean': async () => {
    for (const bad of [{ changed: ['src/other.ts'] }, { left: ['?? x'] }, { branch: 'main' }]) {
      const r = await run(ARGS, c => c.label === 'contract T' ? contract(N(2)) : c.kind === 'commit' ? { committed: true, branch: 'b', head: 'h2', left: [], changed: ['src/f1.ts'], note: '', ...bad } : undefined)
      assert.equal(r.result.clean, false)
    }
  },
  'test failures given as findings: no build, every group of files at once, no checkers': async () => {
    const r = await run({ ...ARGS, findings: Array.from({ length: 12 }, (_, i) => finding(`src/f${i}.ts`, i === 1 ? { also_files: ['src/f0.ts'] } : {})) }, () => undefined)
    assert.equal(r.calls.filter(c => ['build', 'contract', 'check'].includes(c.kind)).length, 0); assert.equal(r.calls.filter(c => c.kind === 'fix').length, 11); assert.equal(r.peak, 11); assert.equal(r.result.clean, true)
  },
  'record files have one writer at a time, beside the work on the code, and no checker votes on a required change': async () => {
    const r = await run({ ...ARGS, records: ['docs/', 'limits.json'], findings: [finding('src/a.ts', { also_files: ['docs/UI.md'] }), finding('src/b.ts'), finding('docs/STATUS.md')] },
      c => /^fix j1\.\d r1$/.test(c.label) ? { results: [...c.prompt.matchAll(/^- id (\S+)/gm)].map(m => ({ id: m[1], outcome: 'fixed', note: '' })), files: [], outside: [finding('Docs/UI.md', { problem: c.label }), finding('limits.json', { problem: c.label }), ...(c.label === 'fix j1.1 r1' ? [finding('src/c.ts')] : [])] } : undefined)
    const fixes = r.calls.filter(c => c.kind === 'fix'), rec = fixes.filter(c => /docs|limits/i.test(/yours alone: (.*)$/m.exec(c.prompt)[1]))
    assert.deepEqual(fixes.map(c => c.label), ['fix records1 r1', 'fix j1.1 r1', 'fix j1.2 r1', 'fix j2.1 r1', 'fix records2 r1']); assert.equal(rec.length, 2)
    assert.deepEqual(rec.map(c => (c.prompt.match(/^- id /gm) || []).length), [2, 4]); assert(rec[0].start < fixes[1].end); assert(rec[1].start >= rec[0].end); assert.equal(r.calls.filter(c => c.kind === 'check').length, 0); assert.equal(r.result.clean, true)
  },
  'older tests are corrected when the code is final, several files to one fixer, and what they find in the code is corrected': async () => {
    const r = await run({ ...ARGS, tests: ['test/'], findings: Array.from({ length: 12 }, (_, i) => finding(`src/f${i}.ts`)) }, c => {
      if (/^fix j1/.test(c.label)) return { results: [...c.prompt.matchAll(/^- id (\S+)/gm)].map(m => ({ id: m[1], outcome: 'fixed', note: '' })), files: [], outside: [finding(`test/${c.label.slice(7).split(' ')[0]}.test.ts`)] }
      if (c.label === 'fix t1.1 r1') return { results: [...c.prompt.matchAll(/^- id (\S+)/gm)].map(m => ({ id: m[1], outcome: 'fixed', note: '' })), files: [], outside: [finding('src/f1.ts')] }
    })
    const at = re => r.calls.filter(c => re.test(c.label))
    assert.equal(at(/^fix j1/).length, 12); assert.equal(at(/^fix t1/).length, 2); assert.equal(at(/^fix j2/).length, 1); assert.equal(at(/^check/).length, 0)
    assert(Math.min(...at(/^fix t1/).map(c => c.start)) >= Math.max(...at(/^(review )?fix j1/).map(c => c.end))); assert.equal(r.result.clean, true); assert.equal(at(/^commit/).length, 1)
  },
  'a test piece answers for its own test file at once': async () => {
    const r = await run({ ...ARGS, tests: ['test/'] }, c => c.label === 'contract T' ? contract([piece(1), piece(2, { files: ['test/f2.test.ts'] })]) : c.label === 'review p2' ? { findings: [finding('test/f2.test.ts')], covered: '' } : undefined)
    assert(r.calls.some(c => c.label === 'fix p2 r1')); assert.equal(r.calls.filter(c => c.label.startsWith('fix t')).length, 0); assert.equal(r.result.clean, true)
  },
  'the reviewer of a fix is told what the fixer passed on': async () => {
    const r = await run({ ...ARGS, findings: [finding('src/a.ts')] }, c => c.label === 'fix j1.1 r1' ? { results: [{ id: 'j1.1.1.1', outcome: 'fixed', note: '' }], files: [], outside: [finding('src/zz.ts')] } : undefined)
    assert(/do not report them again:\n- src\/zz\.ts/.test(r.calls.find(c => c.label === 'review fix j1.1 r1').prompt))
  },
  'a piece for a record file gets no builder; its work is done with the records': async () => {
    const r = await run({ ...ARGS, records: ['docs/'] }, c => c.label === 'contract T' ? contract([piece(1, { needs: ['p2'] }), piece(2, { files: ['docs/A.md'] }), piece(3, { files: ['src/f3.ts', 'docs/B.md'] })]) : undefined)
    assert.deepEqual(r.calls.filter(c => c.kind === 'build').map(c => c.label).sort(), ['build p1', 'build p3']); assert(r.calls.find(c => c.label === 'fix records1 r1').prompt.includes('docs/A.md, docs/B.md')); assert.equal(r.result.clean, true)
  },
  'a new file that a fixer names is not a stray; one critical finding puts only its own files on three checkers': async () => {
    const r = await run({ ...ARGS, findings: [finding('src/a.ts', { critical: true }), finding('src/b.ts')] }, c => c.kind === 'commit' ? { committed: true, branch: 'b', head: 'h2', left: [], changed: ['src/a.ts', 'src/b.ts', 'test/new.test.ts'], note: '' }
      : c.label === 'fix j1.1 r1' ? { results: [{ id: 'j1.1.1.1', outcome: 'fixed', note: '' }], files: [{ file: 'test/new.test.ts', before: 'none', after: 'x' }], outside: [] }
      : /^review fix j1\.\d r1$/.test(c.label) ? { findings: [finding(c.label.includes('j1.1') ? 'src/a.ts' : 'src/b.ts', { severity: 'low' })], covered: '' } : undefined)
    assert.deepEqual(r.result.files_changed_without_owner, []); assert.equal(r.calls.filter(c => c.label.startsWith('check j1.1 ')).length, 3); assert.equal(r.calls.filter(c => c.label.startsWith('check j1.2 ')).length, 1)
  },
  'the check passes: it runs once, on the commit, after every other agent, and no check means none is claimed': async () => {
    const r = await run({ ...ARGS, check: 'run-it --types' }, c => c.label === 'contract T' ? contract(N(3)) : c.kind === 'test' ? CHECK() : undefined)
    const t = r.calls.filter(c => c.kind === 'test')
    assert.equal(t.length, 1); assert(t[0].prompt.includes('run-it --types') && t[0].prompt.includes('commit h2')); assert(t[0].start >= Math.max(...r.calls.filter(c => c !== t[0]).map(c => c.end)))
    assert.equal(r.result.checked, 'passed'); assert.equal(r.result.clean, true)
    assert.equal((await run(ARGS, c => c.label === 'contract T' ? contract(N(3)) : undefined)).result.checked, 'not asked for')
  },
  'what the check finds is fixed in all files at once, tests after the code, committed and checked again': async () => {
    let commits = 0
    const r = await run({ ...ARGS, tests: ['test/'], check: 'x', findings: [finding('src/a.ts')] }, c => c.label === 'test T 1' ? CHECK([finding('src/a.ts'), finding('src/b.ts'), finding('src/c.ts'), finding('test/a.test.ts')]) : c.kind === 'test' ? CHECK()
      : c.kind === 'commit' ? { committed: true, branch: 'b', head: `h${++commits + 1}`, left: [], changed: [], note: '' } : undefined)
    const at = re => r.calls.filter(c => re.test(c.label))
    assert.deepEqual(at(/^fix/).map(c => c.label), ['fix j1.1 r1', 'fix j2.1 r1', 'fix j2.2 r1', 'fix j2.3 r1', 'fix t1.1 r1']); assert.equal(new Set(at(/^fix j2/).map(c => c.start)).size, 1); assert(at(/^fix t1/)[0].start >= Math.max(...at(/^fix j2/).map(c => c.end)))
    assert.equal(at(/^check/).length, 0); assert.deepEqual(r.result.checks.map(x => [x.head, x.passed]), [['h2', false], ['h3', true]]); assert.equal(r.result.head, 'h3'); assert.equal(r.result.checked, 'passed');
    assert(!r.calls.find(c => c.label === 'test T 1').prompt.includes('later run')); assert(r.calls.find(c => c.label === 'test T 2').prompt.includes('diff --name-only h2 h3')); assert.equal(r.result.clean, true)
  },
  'what the check finds is fixed also when the rounds before it are used up': async () => {
    const r = await run({ ...ARGS, check: 'x', findings: [finding('src/a.ts')] }, c => /^fix j[123]\.1 r1$/.test(c.label) ? { results: [...c.prompt.matchAll(/^- id (\S+)/gm)].map(m => ({ id: m[1], outcome: 'fixed', note: '' })), files: [], outside: c.label.includes('j3') ? [] : [finding(`src/n${c.label[5]}.ts`)] }
      : c.label === 'test T 1' ? CHECK([finding('src/a.ts')]) : c.kind === 'test' ? CHECK() : undefined)
    assert(r.calls.some(c => c.label === 'fix j4.1 r1')); assert.equal(r.result.checked, 'passed'); assert.equal(r.result.clean, true)
  },
  'a check that never passes stops after three runs, and its failures stay open': async () => {
    const r = await run({ ...ARGS, check: 'x', findings: [finding('src/a.ts')] }, c => c.kind === 'test' ? CHECK([finding('src/a.ts')]) : undefined)
    assert.equal(r.calls.filter(c => c.kind === 'test').length, 3); assert.equal(r.calls.filter(c => c.kind === 'fix').length, 3); assert.equal(r.result.checked, 'failed'); assert.equal(r.result.still_open.length, 1); assert.equal(r.result.clean, false)
  },
  'a check that did not run, gave no answer, or says "failed" with no cause or "passed" with one: never clean': async () => {
    for (const [answer, checked] of [[CHECK([], { ran: false }), 'not run'], [null, 'not run'], [CHECK([], { passed: false }), 'failed'], [CHECK([finding('src/a.ts')], { passed: true }), 'failed']]) {
      const r = await run({ ...ARGS, check: 'x', findings: [finding('src/a.ts')] }, c => c.kind === 'test' ? answer : undefined)
      assert.equal(r.result.checked, checked); assert.equal(r.result.clean, false)
    }
  },
  'no check runs on an incomplete build or on work that is not committed': async () => {
    const half = await run({ ...ARGS, check: 'x' }, c => c.label === 'contract T' ? contract(N(2)) : c.label.startsWith('build p1') ? null : undefined)
    const loose = await run({ ...ARGS, check: 'x', findings: [finding('src/a.ts')] }, c => c.kind === 'commit' ? null : undefined)
    for (const r of [half, loose]) { assert.equal(r.calls.filter(c => c.kind === 'test').length, 0); assert.equal(r.result.checked, 'not run'); assert.equal(r.result.clean, false) }
  },
  'no contract: it stops and says so; a missing argument is refused': async () => {
    const r = await run(ARGS, () => null)
    assert.equal(r.result.clean, false); assert(r.result.stopped_on); assert.equal(r.calls.length, 2)
    await assert.rejects(run({ ...ARGS, model: undefined }, () => null), /"model" is missing/)
  },
}
;(async () => {
  let bad = 0
  for (const [name, f] of Object.entries(cases)) try { await f(); console.log('ok    ', name) } catch (e) { bad++; console.log('FAILED', name, '\n       ', e.message.split('\n').slice(0, 6).join('\n        ')) }
  console.log(bad ? `${bad} of ${Object.keys(cases).length} failed` : `all ${Object.keys(cases).length} passed`)
  process.exit(bad ? 1 : 0)
})()
