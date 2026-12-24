// Runs swarm-build.js with stand-in agents on a clock of its own, at no cost: node tests/swarm-build.test.cjs
// It checks what the script promises: no two agents change one file at the same time, nobody reads a correction while it is written,
// no finding is lost, builders and fixers start together, and a run in which something is missing never says it is clean.
const fs = require('fs')
const assert = require('assert')
const src = fs.readFileSync(require('path').join(__dirname, '..', 'skills', 'swarm', 'swarm-build.js'), 'utf8').replace('export const meta', 'const meta')
const AsyncFunction = (async () => {}).constructor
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
const FILES = { contract: 9, questions: 5, build: 7, review: 4, check: 3, fix: 4, commit: 1, join: 2, test: 12 }

async function run(args, answer, { cap = 16, types = true, pace = (label, usual) => usual } = {}) {
  let now = 0, busy = 0, waiting = [], timers = []
  const calls = [], editing = new Map(), reading = new Map(), spared = new Map(), logs = []
  // The script turns an agent's error into "no answer", so what a call does wrong is kept here and looked at after the run.
  const wrong = []
  const must = (ok, what) => { if (!ok) wrong.push(what) }
  let peak = 0, peakBuild = 0, commits = 0
  const next = () => { while (busy < cap && waiting.length) { busy++; waiting.shift()() } }
  const agent = async (prompt, opts) => {
    if (opts.agentType && !types) throw new Error(`agent({agentType}): agent type '${opts.agentType}' not found. Available agents: claude`)
    must(opts.model && opts.effort && opts.label && opts.schema, `a call without model, effort, label or schema: ${opts.label}`)
    must(!calls.some(c => c.label === opts.label), `label used twice: ${opts.label}`)
    must(!/undefined|\[object|NaN|\{folder\}/.test(prompt), `a hole in the prompt of ${opts.label}: ${(/.{0,60}(undefined|\[object|NaN|\{folder\}).{0,40}/.exec(prompt) || [''])[0]}`)
    const kind = opts.label.split(' ')[0]
    const c = { label: opts.label, kind, prompt, opts }
    calls.push(c)
    await new Promise(r => { waiting.push(r); next() })
    c.start = now
    peak = Math.max(peak, busy)
    const list = re => ((re.exec(prompt) || [])[1] || '').split(', ').filter(Boolean).map(f => f.toLowerCase())
    const writes = kind === 'build' ? list(/^Your files, and yours alone: (.*)$/m) : kind === 'fix' ? list(/^Your files: (.*)$/m) : kind === 'commit' || kind === 'contract' ? ['*'] : []
    if (kind === 'fix' || kind === 'build') must(writes.length, `${opts.label} has no files`)
    // A reviewer reads the files of its piece or of its faults, and a check without a work tree of its own reads everything.
    const reads = opts.label.startsWith('review fix') ? [...prompt.matchAll(/^- [\w+.-]+\.\d+ ([^:\n]+): /gm)].flatMap(m => m[1].split(', ')).map(f => f.toLowerCase()) : kind === 'test' && !prompt.includes('work tree of its own') ? ['*'] : []
    // A commit takes every file, but not those that its commands leave out.
    if (kind === 'commit') spared.set(opts.label, [...prompt.matchAll(/':\(exclude(?:,icase)?\)([^']+)'/g)].map(m => m[1].toLowerCase()))
    const free = (f, who) => (spared.get(who) || []).some(s => s.endsWith('/') ? f.startsWith(s) : f === s)
    const clash = (mine, theirs) => [...theirs].find(([f, who]) => who !== opts.label && (f === '*' ? !mine.every(m => free(m, who)) : mine.includes('*') ? !free(f, opts.label) : mine.includes(f)))
    const x = writes.length && clash(writes, editing); must(!x, `${opts.label} and ${x && x[1]} change ${x && x[0]} at the same time`)
    const y = writes.length && clash(writes, [...reading].flatMap(([who, fs]) => fs.map(f => [f, who]))); must(!y, `${opts.label} changes ${y && y[0]} while ${y && y[1]} reads it`)
    const z = reads.length && clash(reads, editing); must(!z, `${opts.label} reads ${z && z[0]} while ${z && z[1]} changes it`)
    writes.forEach(f => editing.set(f, opts.label)); if (reads.length) reading.set(opts.label, reads)
    c.writes = writes
    peakBuild = Math.max(peakBuild, calls.filter(x => x.kind === 'build' && x.start !== undefined && x.end === undefined).length)
    await new Promise(r => timers.push({ at: now + pace(opts.label, (opts.label.startsWith('fix records') ? 25 : opts.label === 'test T 1' ? 60 : FILES[kind] || 4) * (1 + (calls.length % 5) / 5)), r }))
    c.end = now
    writes.forEach(f => editing.delete(f)); reading.delete(opts.label)
    busy--; next()
    const a = answer(c, () => calls.length)
    if (a instanceof Error) throw a
    return a === undefined ? fallback(c) : a
  }
  const fallback = c => {
    if (c.kind === 'build') return { built: true, summary: 's', plan_differences: [], open_items: [], outside: [] }
    if (c.kind === 'review' || c.label.startsWith('check contract')) return { findings: [], count: 0, covered: 'c' }
    if (c.kind === 'questions') return { questions: [] }
    if (c.kind === 'join') return { faults: ids(c).map(i => ({ ids: [i], keep: i, shared: '' })) }
    if (c.kind === 'fix') return FIX(c)
    if (c.kind === 'commit') return COMMIT({ head: `h${++commits + 1}` })
    throw new Error('no answer for ' + c.label)
  }
  const parallel = async ts => copied(await Promise.all(ts.map(async t => { try { return await t() } catch (e) { wrong.push(`a part of the script failed: ${e.stack}`); return null } })))
  let result, failed, over = false
  new AsyncFunction('agent', 'parallel', 'log', 'phase', 'args', src)(agent, parallel, m => logs.push(m), () => {}, args).then(r => { result = r; over = true }, e => { failed = e; over = true })
  while (!over) {
    for (let i = 0; i < 60; i++) await null
    await new Promise(setImmediate)
    if (over || !timers.length) { if (!over && !waiting.length && !timers.length) await new Promise(setImmediate); if (!over && !timers.length) throw new Error(`the run stands still after ${calls.length ? calls[calls.length - 1].label : 'nothing'}`); continue }
    timers.sort((a, b) => a.at - b.at)
    const t = timers.shift(); now = t.at; t.r()
  }
  if (failed) throw failed
  const own = calls.map(c => (/in your scratchpad directory, with the name (\S+)\. All agents/.exec(c.prompt) || [])[1])
  calls.forEach((c, i) => must(own[i] === `${args.id}-${c.label.replace(/ /g, '-')}`, `${c.label} has the scratch folder ${own[i]}`))
  must(new Set(own).size === own.length, 'two agents have one scratch folder')
  assert.deepEqual(wrong, [])
  const at = re => calls.filter(c => re.test(c.label))
  return { result, calls, at, logs, minutes: now, peak, peakBuild }
}

const ids = c => [...c.prompt.matchAll(/^- id (\S+)/gm)].map(m => m[1])
const FIX = (c, more = {}, outcome = 'fixed') => ({ results: ids(c).map(id => ({ id, outcome, note: 'n' })), files: outcome === 'fixed' ? c.writes.map(file => ({ file, before: 'a1', after: 'b2' })) : [], outside: [], ...more })
const COMMIT = (more = {}) => ({ branch: 'b', head: 'h2', left: [], changed: [], generated: true, note: '', ...more })
const ARGS = { id: 'T', plan: 'p.md', folder: 'C:/w/t', branch: 'b', base: 'h0', model: 'm1', light_model: 'm2' }
const piece = (i, more = {}) => ({ id: `p${i}`, title: `t${i}`, files: [`src/f${i}.ts`], work: `w${i}`, critical: false, size: 1 + (i % 3), needs: [], ...more })
const contract = pieces => ({ head: 'h1', summary: 'c', files: ['src/types.ts'], pieces })
const finding = (file, more = {}) => ({ severity: 'medium', file, problem: `wrong in ${file}`, evidence: 'e', fix: 'x', ...more })
const CHECK = (findings = [], more = {}) => ({ ran: true, passed: !findings.length, command: 'x', output: 'o', left_out: [], findings, ...more })
const N = (n, f = () => ({})) => Array.from({ length: n }, (_, i) => piece(i + 1, f(i + 1)))
const F = (n, f = i => finding(`src/f${i}.ts`)) => Array.from({ length: n }, (_, i) => f(i))
const Q = (...q) => ({ questions: q.map((x, i) => ({ id: `q${i + 1}`, question: x, follow: `follow ${x}` })) })
const found = (...findings) => ({ findings, count: findings.length, covered: '' })
const cases = {
  'twenty free pieces: sixteen builders at once, a clean end': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract(N(20)) : undefined)
    assert.equal(r.result.clean, true); assert.equal(r.peakBuild, 16); assert.equal(r.result.pieces.length, 20)
  },
  'what must never go wrong is written down first, reaches the contract, the builders and the reviewers, and one reviewer follows each question through all pieces': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract(N(10)) : c.label === 'questions T' ? Q('ONE SIDE WRITES', 'PASS HAS LOOKED') : c.label === 'review question 2' ? found(finding('src/f3.ts', { problem: 'PASS without a look' })) : undefined)
    const [q, k] = [r.at(/^questions/), r.at(/^contract/)]
    assert.equal(q.length, 1); assert(k[0].start >= q[0].end); assert(k[0].prompt.includes('Where the plan leaves it open')); assert(q[0].prompt.includes('The step\'s plan: p.md') && q[0].prompt.includes('an empty list is the right answer'))
    for (const c of r.calls.filter(c => /^(contract|build|review p\d|check contract)/.test(c.label))) assert(c.prompt.includes('\n- ONE SIDE WRITES follow ONE SIDE WRITES\n- PASS HAS LOOKED follow PASS HAS LOOKED\n'), c.label)
    assert(r.at(/^build/).every(c => c.prompt.includes('write it so that it holds')))
    const views = r.at(/^review question/); assert.deepEqual(views.map(c => c.label), ['review question 1', 'review question 2'])
    assert(views[0].prompt.includes('ONE SIDE WRITES follow ONE SIDE WRITES') && !views[0].prompt.includes('PASS HAS LOOKED')); assert(N(10).every(p => views[0].prompt.includes(`${p.id} [${p.files[0]}]`))); assert.equal(new Set(r.at(/^review (question|rules|joins|plan)/).map(c => c.start)).size, 1, 'beside the other sides')
    assert.deepEqual(r.at(/^fix j1/).flatMap(c => c.writes), ['src/f3.ts']); assert.deepEqual(r.result.questions.map(x => x.question), ['ONE SIDE WRITES', 'PASS HAS LOOKED']); assert.equal(r.result.clean, true)
  },
  'a step in which nothing can do harm has no questions, and nobody is told of any; when no agent answers, the run goes on and is not clean': async () => {
    const none = await run(ARGS, c => c.label === 'contract T' ? contract(N(3)) : undefined)
    assert.equal(none.at(/^review question/).length, 0); assert(!none.calls.some(c => c.kind !== 'questions' && /must never go wrong/i.test(c.prompt))); assert.equal(none.result.clean, true)
    const dead = await run(ARGS, c => c.label === 'contract T' ? contract(N(3)) : c.kind === 'questions' ? null : undefined)
    assert.deepEqual(dead.at(/^questions/).map(c => c.label), ['questions T', 'questions T again']); assert.equal(dead.at(/^build/).length, 3); assert.equal(dead.result.clean, false); assert(/never go wrong/.test(dead.result.not_reviewed[0]))
    assert.equal((await run({ ...ARGS, findings: F(2) }, () => undefined)).at(/^questions/).length, 0, 'a batch of faults has no plan to ask about')
  },
  'nobody waits for another agent: those who work in the folder are told so, and the agent that runs the check is not': async () => {
    const r = await run({ ...ARGS, check: 'x' }, c => c.label === 'contract T' ? contract(N(3)) : c.label === 'review rules' ? found(finding('src/f1.ts')) : c.kind === 'test' ? CHECK() : undefined)
    for (const c of r.calls) assert.equal(c.prompt.includes('Wait for nobody: no sleep'), !['commit', 'test'].includes(c.kind), c.label)
  },
  'a finding in an ordinary piece goes straight to its fixer and is reviewed once': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract(N(20)) : /^review p\d*[02468]$/.test(c.label) ? found(finding(`src/f${c.label.slice(8)}.ts`)) : undefined)
    assert.equal(r.result.clean, true); assert.equal(r.result.fixes.length, 10); assert.equal(r.at(/^review fix p/).length, 10); assert.equal(r.at(/^check (?!contract)/).length, 0)
  },
  'a file in two pieces gets one builder, however its path is written': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract([piece(1), piece(2, { files: ['./src/F1.ts', 'src/f2.ts'] }), piece(3, { files: ['C:\\w\\t\\src\\f2.ts'], needs: ['p1'] }), piece(4, { needs: ['p3'] })]) : undefined)
    assert.deepEqual(r.result.pieces.map(p => p.id).sort(), ['p1+p2+p3', 'p4']); assert.equal(r.result.clean, true)
  },
  'one file has one owner, however an agent writes its path; a piece that names no file is reported': async () => {
    const ways = ['src/a.ts', './src/a.ts', 'src\\a.ts', 'SRC/A.ts', 'C:\\w\\t\\src\\a.ts', '/c/w/t/src/a.ts', 'C:/w/t//src/a.ts', 'src/./a.ts', 'c:/W/T/./src//a.ts ']
    const r = await run({ ...ARGS, findings: ways.flatMap(w => F(3, i => finding(w, { problem: `${w} ${i}` }))) }, () => undefined)
    assert.equal(r.at(/^fix/).length, 1); assert.deepEqual(r.at(/^fix/)[0].writes, ['src/a.ts']); assert.equal(r.result.fixes.length, 27)
    const none = await run(ARGS, c => c.label === 'contract T' ? contract([piece(1), piece(2, { files: [] })]) : undefined); assert(/p2, which names no file/.test(none.result.not_reviewed[0])); assert.equal(none.result.clean, false)
  },
  'pieces that need each other, and a need that does not exist, do not stop the run': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract([piece(1, { needs: ['p2'] }), piece(2, { needs: ['p3'] }), piece(3, { needs: ['p1', 'gone'] })]) : undefined)
    assert.equal(r.result.clean, true); assert.equal(r.result.pieces.length, 3)
  },
  'a needed piece is built first': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract([piece(1, { needs: ['p2'] }), piece(2)]) : undefined)
    assert(r.at(/^build p1$/)[0].start >= r.at(/^build p2$/)[0].end)
  },
  'a change asked for in another file, also one that no piece has, waits for the joined round and gets one owner there': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract(N(6)) : c.label === 'build p1' ? { built: true, summary: '', plan_differences: [], open_items: [], outside: [finding('src/f2.ts'), finding('src/types.ts')] } : c.label === 'review p3' ? found(finding('src/f3.ts', { also_files: ['src/f4.ts'] })) : undefined)
    const fixes = r.at(/^fix/)
    assert.equal(r.result.clean, true); assert(fixes.every(f => f.label.startsWith('fix j1.'))); assert.deepEqual(fixes.flatMap(f => f.writes).sort(), ['src/f2.ts', 'src/f3.ts', 'src/f4.ts', 'src/types.ts'])
    assert(fixes.every(f => f.start >= Math.max(...r.at(/^build/).map(c => c.end))))
  },
  'what is left of a piece after one fix goes to the joined round and holds up nobody': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract(N(3)) : c.label === 'review p1' || c.label === 'review fix p1' ? found(finding('src/f1.ts')) : undefined)
    assert.deepEqual(r.at(/^fix/).map(c => c.label), ['fix p1', 'fix j1.1']); assert(r.at(/^fix j1/)[0].start >= Math.max(...r.at(/^review (joins|plan|tests|rules)/).map(c => c.end))); assert.equal(r.result.clean, true)
  },
  'a fix that asks for another file gets a second round': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract(N(3)) : c.label === 'review tests' ? found(finding('src/f1.ts')) : c.label === 'fix j1.1' ? FIX(c, { outside: [finding('src/f2.ts')] }) : undefined)
    assert.deepEqual(r.at(/^fix j2\.1$/)[0].writes, ['src/f2.ts']); assert.equal(r.result.clean, true)
  },
  'faults that overlap in a long chain are cut into short lists, all at once, and no finding is lost': async () => {
    const chain = F(120, i => finding(`src/c${i}.ts`, { also_files: [`src/c${i + 1}.ts`], problem: `chain ${i}` }))
    const r = await run({ ...ARGS, findings: chain }, () => undefined, { cap: 40 })
    const fixes = r.at(/^fix j1\./), all = fixes.map(c => c.prompt).join('\n')
    assert(fixes.length >= 10, `${fixes.length} fixers`); assert(Math.max(...fixes.map(c => ids(c).length)) <= 12); assert(chain.every(f => all.includes(`problem: ${f.problem}\n`)))
    assert.equal(new Set(fixes.map(c => c.start)).size, 1); assert.equal(new Set(fixes.flatMap(c => c.writes)).size, 121); assert.equal(r.result.fixes.length, 120); assert.equal(r.result.clean, true)
  },
  'one file with very many faults has one fixer, and the others do not wait in its list': async () => {
    const r = await run({ ...ARGS, findings: [...F(30, i => finding('src/hub.ts', { problem: `hub ${i}` })), ...F(10)] }, () => undefined)
    const hub = r.at(/^fix j1\./).filter(c => c.writes.includes('src/hub.ts'))
    assert.equal(hub.length, 1); assert.deepEqual(hub[0].writes, ['src/hub.ts']); assert.equal(ids(hub[0]).length, 30); assert(r.at(/^fix j1\./).length > 1); assert.equal(r.result.clean, true)
  },
  'the joining agent forgets an id, names one twice, invents one and drops a file: every finding stays in exactly one fault, with its files': async () => {
    const r = await run({ ...ARGS, findings: F(9, i => finding(`src/f${i}.ts`, { also_files: i === 1 ? ['src/x.ts', 'src/y.ts'] : [], problem: `fault ${i}` })) }, c => c.label === 'join j1' ? { faults: [
      { ids: ['j1-1', 'j1-2', 'j1-99'], keep: 'j1-2', shared: 'the name is abc', without: [{ file: 'src/x.ts', reason: 'only read there' }, { file: 'src/y.ts', reason: '' }] }, { ids: ['j1-2', 'j1-3'], keep: 'j1-9', shared: '' }, { ids: [], keep: '', shared: '' }] } : undefined)
    const fixes = r.at(/^fix j1\./), all = fixes.map(c => c.prompt).join('\n')
    assert.equal(r.result.fixes.length, 8); assert(F(9).every((_, i) => all.includes(`fault ${i}`))); assert(all.includes('what all its files must share: the name is abc'))
    const files = fixes.flatMap(c => c.writes); assert(!files.includes('src/x.ts')); assert(files.includes('src/y.ts')); assert(r.at(/^review fix/).some(c => c.prompt.includes('left out as needing no change: src/x.ts (only read there)'))); assert.equal(r.result.clean, true)
  },
  'the joining agent gives no answer: every finding is a fault of its own': async () => {
    const r = await run({ ...ARGS, findings: F(9) }, c => c.kind === 'join' ? null : undefined)
    assert.equal(r.at(/^join/).length, 2); assert.equal(r.result.fixes.length, 9); assert.equal(r.result.clean, true)
  },
  'a fault in several hands: each owner does its part at the same time, and one reviewer reads all parts when the last one is done': async () => {
    const wide = finding('src/w0.ts', { also_files: F(19, i => i).map(i => `src/w${i + 1}.ts`), problem: 'wide' })
    const r = await run({ ...ARGS, findings: [wide] }, c => c.label === 'fix j1.2' ? FIX(c, { files: [] }, 'rejected') : undefined)
    const fixes = r.at(/^fix j1\./), rv = r.at(/^review fix j1/)
    assert.equal(fixes.length, 3); assert.equal(new Set(fixes.map(c => c.start)).size, 1); assert.equal(rv.length, 1); assert(rv[0].start >= Math.max(...fixes.map(c => c.end)))
    assert.equal((rv[0].prompt.match(/^  owner of /gm) || []).length, 3); assert(/rejected, n/.test(rv[0].prompt) && /fixed, n/.test(rv[0].prompt)); assert.equal(r.result.fixes.length, 1); assert.equal(r.result.clean, true)
  },
  'every owner says that the fault is somewhere else, or one does not do its part: it goes back whole to one owner': async () => {
    const wide = finding('src/w0.ts', { also_files: F(19, i => i).map(i => `src/w${i + 1}.ts`) })
    for (const bad of [c => /^fix j1\./.test(c.label) ? FIX(c, {}, 'nothing') : undefined, c => c.label === 'fix j1.3' ? FIX(c, {}, 'not-done') : undefined, c => c.label.startsWith('fix j1.2') ? null : undefined]) {
      const r = await run({ ...ARGS, findings: [wide] }, bad)
      const again = r.at(/^fix j2/); assert.equal(again.length, 1); assert.equal(again[0].writes.length, 20); assert.equal(r.result.still_open.length, 0); assert.equal(r.result.clean, true)
    }
  },
  'a fault that nobody corrects stays open after three rounds, once': async () => {
    const r = await run({ ...ARGS, findings: [finding('src/a.ts', { also_files: ['src/b.ts'] })] }, c => c.kind === 'fix' ? FIX(c, {}, 'nothing') : undefined)
    assert.equal(r.at(/^fix/).length, 3); assert.equal(r.result.still_open.length, 1); assert.deepEqual(r.result.still_open[0].also_files, ['src/b.ts']); assert.equal(r.result.clean, false)
  },
  'a fault that its owner rejects is closed, unless the reviewer says that the rejection is wrong': async () => {
    const yes = await run({ ...ARGS, findings: [finding('src/a.ts')] }, c => c.kind === 'fix' ? FIX(c, {}, 'rejected') : undefined)
    assert.equal(yes.at(/^fix/).length, 1); assert.equal(yes.at(/^review fix/).length, 1); assert.equal(yes.result.clean, true)
    const no = await run({ ...ARGS, findings: [finding('src/a.ts')] }, c => c.label === 'fix j1.1' ? FIX(c, {}, 'rejected') : c.label === 'review fix j1.1' ? found(finding('src/a.ts')) : undefined)
    assert.equal(no.at(/^fix/).length, 2)
  },
  'what a fixer changed beside its faults has a reviewer and is no stray': async () => {
    const r = await run({ ...ARGS, findings: [finding('src/a.ts'), finding('src/b.ts')] }, c => c.kind === 'commit' ? COMMIT({ changed: ['src/a.ts', 'src/b.ts', 'test/new.test.ts'] }) : c.kind === 'fix' ? FIX(c, { files: [{ file: 'src/a.ts', before: 'a', after: 'b' }, { file: 'test/new.test.ts', before: 'none', after: 'x' }] }) : undefined)
    assert(r.at(/^review fix/)[0].prompt.includes('test/new.test.ts: new file')); assert.deepEqual(r.result.files_changed_without_owner, []); assert.equal(r.result.clean, true)
  },
  'a fixer is told what is in the hands of others, and may claim the rest; a piece may not': async () => {
    const r = await run({ ...ARGS, findings: [...F(8, i => finding('src/a.ts', { problem: `a${i}` })), ...F(8, i => finding('src/b.ts', { problem: `b${i}` }))] }, () => undefined)
    const [a, b] = r.at(/^fix j1/)
    assert(a.prompt.includes(`never yours: ${b.writes[0]}.`) && b.prompt.includes(`never yours: ${a.writes[0]}.`)); assert(a.prompt.includes('mkdir C:/w/t-claims/h0/j1/'))
    const p = await run(ARGS, c => c.label === 'contract T' ? contract(N(2)) : c.label === 'review p1' ? found(finding('src/f1.ts')) : undefined)
    assert(!p.at(/^fix p1/)[0].prompt.includes('mkdir'))
  },
  'a piece that is never built: not clean, the joins are not called reviewed, nothing that was found is lost': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract([piece(1), piece(2, { needs: ['p1'] }), piece(3)]) : c.label.startsWith('build p1') ? null : c.label === 'build p3' ? { built: true, summary: '', plan_differences: [], open_items: [], outside: [finding('src/z.ts')] } : undefined)
    assert.equal(r.result.clean, false); assert.deepEqual(r.result.not_built.sort(), ['p1', 'p2']); assert(r.result.not_reviewed.includes('the joins between the pieces')); assert(r.calls.some(c => c.kind === 'commit')); assert.equal(r.result.still_open.length, 1)
  },
  'a builder that reports "not built" gets a second one': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract(N(2)) : c.label === 'build p1' ? { built: false, summary: '', plan_differences: [], open_items: [], outside: [] } : undefined)
    assert(r.calls.some(c => c.label === 'build p1 second')); assert.equal(r.result.clean, true)
  },
  'on a critical piece the builder thinks hard and the fixer is told so, and no finding waits for a checker, there or anywhere else': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract([piece(1, { critical: true }), ...N(9).slice(1)]) : /^review p[12]$/.test(c.label) ? found(finding(`src/f${c.label.slice(8)}.ts`)) : c.label === 'review rules' ? found(...F(8, i => finding(`src/f${i + 1}.ts`, { problem: `r${i}` }))) : undefined, { cap: 40 })
    assert.equal(r.at(/^build p1$/)[0].opts.effort, 'high'); assert.equal(r.at(/^build p2$/)[0].opts.effort, 'medium'); assert(r.at(/^fix p1$/)[0].prompt.includes('CRITICAL') && !r.at(/^fix p2$/)[0].prompt.includes('CRITICAL'))
    assert.deepEqual(r.at(/^check/).map(c => c.label), ['check contract T']); assert.equal(new Set(r.at(/^fix j1\./).map(c => c.start)).size, 1, 'all owners start at once'); assert(r.at(/^fix /).every(c => c.prompt.includes('Nobody checked it before you.')))
    const given = await run({ ...ARGS, findings: [finding('src/a.ts', { critical: true })] }, () => undefined); assert(given.at(/^fix/)[0].prompt.includes('CRITICAL')); assert(given.at(/^review fix/)[0].prompt.includes('was something changed that was right as it stood'))
  },
  'the usage limit comes in the middle of the build: no new agent is started, the run says why, and is not clean': async () => {
    let built = 0, refused = 0, asked = 0, calls = () => 0
    const r = await run(ARGS, (c, n) => { calls = n; if (c.label === 'contract T') return contract(N(30)); if (c.kind === 'build' && built < 12) { built++; return undefined } if (built < 12) return undefined; if (++refused === 6) asked = n(); return null })
    // Calls that wait for a place when the limit comes are refused too, at no cost. After the sixth refusal the script makes no new one.
    assert.equal(calls(), asked); assert.equal(r.result.clean, false); assert.equal(r.result.committed, false); assert(/limit/.test(r.result.stopped_on)); assert(/resumeFromRunId/.test(r.result.go_on)); assert.equal(r.result.not_built.length, 18); assert(r.result.not_reviewed.length >= 4)
  },
  'the usage limit comes while faults are joined, corrected or committed: what is open is returned, and no agent runs on': async () => {
    for (const from of ['join', 'fix', 'commit']) {
      let over = false
      const r = await run({ ...ARGS, check: 'x', findings: F(30) }, c => { over = over || c.kind === from; return over ? null : undefined })
      assert.equal(r.result.clean, false); assert.equal(r.result.checked, 'not run'); assert.equal(r.result.committed, false); assert(r.calls.length < 60, `${from}: ${r.calls.length} calls`); if (from !== 'commit') assert.equal(r.result.still_open.length, 30, from)
    }
  },
  'five agents that fail one after another do not stop a run that goes on': async () => {
    let bad = 0
    const r = await run(ARGS, c => c.label === 'contract T' ? contract(N(5)) : /^build p\d$/.test(c.label) && bad++ < 5 ? null : undefined)
    assert.equal(r.at(/ again$/).length, 5); assert.equal(r.result.stopped_on, undefined); assert.equal(r.result.clean, true)
  },
  'a session that does not know the small agent types uses the usual one, and the run is the same': async () => {
    const f = c => c.label === 'contract T' ? contract(N(5)) : c.label === 'review p1' ? found(finding('src/f1.ts')) : undefined
    const R = { ...ARGS, rule_files: ['C:/r/RULES.md'] }, a = await run(R, f), b = await run(R, f, { types: false })
    assert(a.calls.every(c => c.opts.agentType)); assert.equal(a.at(/^build p1/)[0].opts.agentType, 'swarm:writer'); assert.equal(a.at(/^review p1/)[0].opts.agentType, 'swarm:reader')
    assert(b.calls.every(c => !c.opts.agentType && !('as' in c.opts))); assert.deepEqual(b.calls.map(c => c.label), a.calls.map(c => c.label)); assert.equal(b.result.clean, true); assert.equal(b.logs.filter(l => /does not know/.test(l)).length, 1); assert.deepEqual(b.calls.filter(c => c.prompt.includes('RULES.md')).map(c => c.label), ['review rules'])
    // Without rules files the agents would not know the rules, so they start with the full text.
    assert((await run(ARGS, f)).calls.every(c => !c.opts.agentType))
  },
  'a reviewer whose list is shorter than it says is asked again, and twice so is not reviewed': async () => {
    const lost = { findings: [], count: 10, covered: '{"findings_count":10}' }
    const once = await run(ARGS, c => c.label === 'contract T' ? contract(N(2)) : c.label === 'review p1' ? lost : c.label === 'review p1 once more' ? found(finding('src/f1.ts')) : undefined)
    assert.equal(once.at(/^fix p1$/).length, 1); assert.equal(once.result.clean, true)
    const twice = await run(ARGS, c => c.label === 'contract T' ? contract(N(2)) : /^review p1/.test(c.label) ? lost : undefined)
    assert.deepEqual(twice.result.not_reviewed, ['piece p1']); assert.equal(twice.result.clean, false)
    const part = await run(ARGS, c => c.label === 'contract T' ? contract(N(2)) : c.label === 'review p1' ? { ...found(finding('src/f1.ts', { problem: 'arrived first' })), count: 2 } : c.label === 'review p1 once more' ? found(finding('src/f1.ts', { problem: 'arrived later' })) : undefined)
    assert.deepEqual(part.result.fixes.map(f => f.problem), ['arrived first', 'arrived later']); assert.equal(part.result.clean, true)
  },
  'the reviewer of a fix gives no answer: not clean': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract(N(2)) : c.label === 'review p1' ? found(finding('src/f1.ts')) : c.label.startsWith('review fix') ? null : undefined)
    assert.equal(r.result.clean, false); assert.equal(r.result.not_reviewed.length, 1)
  },
  'findings that never end stop after three joined rounds and stay open': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract(N(2)) : /^review (p1$|fix )/.test(c.label) ? found(finding('src/f1.ts')) : undefined)
    assert.deepEqual(r.at(/^fix/).map(c => c.label), ['fix p1', 'fix j1.1', 'fix j2.1', 'fix j3.1']); assert.equal(r.result.still_open.length, 1); assert.equal(r.result.clean, false)
  },
  'a file changed without an owner, a file left behind, or the wrong branch: not clean; nothing to commit is no fault': async () => {
    for (const bad of [{ changed: ['src/other.ts'] }, { left: ['?? x'] }, { branch: 'main' }]) {
      const r = await run(ARGS, c => c.label === 'contract T' ? contract(N(2)) : c.kind === 'commit' ? COMMIT({ changed: ['src/f1.ts'], ...bad }) : undefined)
      assert.equal(r.result.clean, false)
    }
    const r = await run({ ...ARGS, check: 'x', findings: [finding('src/a.ts')] }, c => c.kind === 'commit' ? COMMIT({ head: 'h0', note: 'nothing to commit' }) : c.kind === 'test' ? CHECK() : undefined)
    assert.equal(r.result.committed, true); assert.equal(r.result.checked, 'passed'); assert.equal(r.result.clean, true)
  },
  'failures given as findings: no build, all owners at once, no checkers': async () => {
    const r = await run({ ...ARGS, findings: F(60, i => finding(`src/f${i}.ts`, i === 1 ? { also_files: ['src/f0.ts'] } : {})) }, () => undefined)
    assert.equal(r.calls.filter(c => ['build', 'contract', 'check'].includes(c.kind)).length, 0); const fixes = r.at(/^fix/); assert(fixes.length >= 8 && fixes.length <= 16); assert.equal(new Set(fixes.map(c => c.start)).size, 1); assert.equal(r.result.fixes.length, 60); assert.equal(r.result.clean, true)
  },
  'record files have one writer at a time, beside the work on the code; what they need in the code is done; it ends': async () => {
    const r = await run({ ...ARGS, records: ['docs/', 'limits.json'], findings: [finding('src/a.ts', { also_files: ['docs/UI.md'] }), finding('src/b.ts'), finding('docs/STATUS.md')] },
      c => c.label === 'fix j1.1' ? FIX(c, { outside: [finding('Docs/UI.md', { problem: c.label }), finding('limits.json', { problem: c.label }), finding('src/c.ts')] }) : undefined)
    const rec = r.at(/^fix records/)
    assert.deepEqual(r.at(/^fix/).map(c => c.label).sort(), ['fix j1.1', 'fix j2.1', 'fix records1', 'fix records2']); assert.deepEqual(rec.map(c => ids(c).length), [1, 3]); assert(rec[0].start < r.at(/^fix j1.1$/)[0].end); assert(rec[1].start >= rec[0].end); assert.equal(r.result.clean, true)
    const back = await run({ ...ARGS, records: ['docs/'], findings: [finding('docs/A.md')] }, c => c.label === 'fix records1' ? FIX(c, { outside: [finding('src/cite.ts')] }) : undefined)
    assert.deepEqual(back.at(/^fix j/)[0].writes, ['src/cite.ts']); assert.equal(back.result.clean, true)
    const never = await run({ ...ARGS, records: ['docs/'], findings: [finding('docs/A.md')] }, c => /^review fix records/.test(c.label) ? found(finding('docs/A.md', { also_files: ['docs/B.md'] })) : undefined)
    assert.equal(never.at(/^fix records/).length, 3); assert.equal(never.result.still_open.length, 1); assert.equal(never.result.clean, false)
  },
  'a piece for a record file gets no builder; its work is done with the records, beside the review of the joins': async () => {
    const r = await run({ ...ARGS, records: ['docs/'] }, c => c.label === 'contract T' ? contract([piece(1, { needs: ['p2'] }), piece(2, { files: ['docs/A.md'] }), piece(3, { files: ['src/f3.ts', 'docs/B.md'] })]) : undefined)
    assert.deepEqual(r.at(/^build/).map(c => c.label).sort(), ['build p1', 'build p3']); assert(r.at(/^fix records1$/)[0].prompt.includes('docs/A.md, docs/B.md')); assert(r.at(/^fix records1$/)[0].start < Math.max(...r.at(/^review rules/).map(c => c.end))); assert.equal(r.result.clean, true)
  },
  'generated files are written by their command before the last commit, and nobody is asked to change them': async () => {
    const r = await run({ ...ARGS, records: ['docs/'], generated: ['docs/API.md', 'gen/'], generate: 'node make-docs.js' }, c => c.label === 'contract T' ? contract([piece(1, { files: ['src/f1.ts', 'gen/x.ts'] }), piece(2)]) : c.label === 'review rules' ? found(finding('docs/API.md'), finding('src/f1.ts', { also_files: ['gen/y.ts'] })) : c.kind === 'commit' ? COMMIT({ changed: ['docs/API.md', 'gen/x.ts', 'src/f1.ts'] }) : undefined)
    assert(!r.calls.some(c => c.writes.some(f => /^gen|api\.md/.test(f)))); assert.deepEqual(r.at(/^commit/).map(c => c.prompt.includes('node make-docs.js')), [false, true]); assert.equal(r.at(/^fix/).length, 1); assert.deepEqual(r.result.files_changed_without_owner, []); assert.equal(r.result.clean, true)
  },
  'the command for the generated files fails: not clean, unless a later commit writes them; the files without a command are refused': async () => {
    const G = { ...ARGS, generated: ['gen/'], generate: 'x', findings: F(1) }
    const bad = await run(G, c => c.kind === 'commit' ? COMMIT({ generated: false, note: 'exit 1' }) : undefined)
    assert.deepEqual(bad.result.not_reviewed, ['the generated files: their command failed']); assert.equal(bad.result.clean, false)
    let n = 0; const later = await run({ ...G, check: 'x' }, c => c.kind === 'commit' ? COMMIT({ generated: n++ > 0 }) : c.label === 'test T 1' ? CHECK(F(1)) : c.kind === 'test' ? CHECK() : undefined)
    assert.equal(later.result.clean, true)
    await assert.rejects(run({ ...ARGS, generated: ['gen/'], findings: [] }, () => undefined), /without `generate`/)
  },
  'decisions that come during the run are given to owners, and the rounds end when a look finds none': async () => {
    const r = await run({ ...ARGS, decisions: 'C:/x/decisions.md' }, c => c.label === 'contract T' ? contract(N(3)) : c.label === 'join j1' ? { faults: [], decisions: [finding('src/f1.ts', { also_files: ['src/f2.ts'], problem: 'decision 7' })] } : undefined)
    assert(r.at(/^join/).every(c => c.prompt.includes('C:/x/decisions.md'))); assert(r.at(/^review rules/)[0].prompt.includes('C:/x/decisions.md')); assert(r.at(/^fix j1\.1/)[0].prompt.includes('decision 7')); assert.equal(r.at(/^join/).length, 3); assert.equal(r.result.clean, true)
  },
  'two findings that ask for opposite things: the question comes back for a person': async () => {
    const r = await run({ ...ARGS, findings: F(8) }, c => c.kind === 'join' ? { faults: [{ ids: ['j1-1', 'j1-2'], keep: 'j1-1', shared: 'no limit', question: 'limit or no limit?' }] } : undefined)
    assert.deepEqual(r.result.to_decide, ['limit or no limit?'])
  },
  'a check that names no {folder} runs once, at the end, when nobody writes; no check means none is claimed': async () => {
    const r = await run({ ...ARGS, check: 'run-it --types' }, c => c.label === 'contract T' ? contract(N(3)) : c.kind === 'test' ? CHECK() : undefined)
    const t = r.at(/^test/)
    assert.equal(t.length, 1); assert(t[0].prompt.includes('run-it --types') && t[0].prompt.includes('The commit to check: h3')); assert(t[0].start >= Math.max(...r.calls.filter(c => c !== t[0]).map(c => c.end)))
    assert.equal(r.at(/^review (older )?tests/).length, 1); assert.equal(r.result.checked, 'passed'); assert.equal(r.result.clean, true)
    assert.equal((await run(ARGS, c => c.label === 'contract T' ? contract(N(3)) : undefined)).result.checked, 'not asked for')
  },
  'a check with a {folder} runs early in a work tree of its own; nobody waits for it, and its causes reach one owner each': async () => {
    let commits = 0
    const r = await run({ ...ARGS, tests: ['test/'], check: 'run-it {folder} --types' }, c => c.label === 'contract T' ? contract([...N(3), piece(4, { files: ['test/f1.test.ts'] })]) : c.label === 'review rules' ? found(finding('src/f1.ts')) : c.label === 'test T 1' ? CHECK([finding('src/f1.ts', { problem: 'does not build' }), finding('src/f9.ts')]) : c.kind === 'test' ? CHECK()
      : c.kind === 'commit' ? COMMIT({ head: `h${++commits + 1}` }) : undefined)
    const [one, two] = r.at(/^test/)
    assert(one.prompt.includes('run-it C:/w/t-check --types') && one.prompt.includes('early')); assert(one.start < Math.min(...r.at(/^review rules/).map(c => c.end))); assert(r.at(/^fix j1/)[0].start < one.end)
    const later = r.at(/^fix j2/); assert.deepEqual(later.flatMap(c => c.writes).sort(), ['src/f1.ts', 'src/f9.ts']); assert(later.every(c => c.start >= one.end))
    assert(two.prompt.includes('diff --name-only h2 h3')); assert.deepEqual(r.result.checks.map(x => [x.head, x.early, x.passed]), [['h2', true, false], ['h3', false, true]])
    assert.deepEqual(r.at(/^review (older )?tests/).map(c => c.label), ['review tests 1']); assert.equal(r.result.checked, 'passed'); assert.equal(r.result.clean, true)
  },
  'an early check that does not run stops nothing: the last one decides': async () => {
    const r = await run({ ...ARGS, check: 'x {folder}' }, c => c.label === 'contract T' ? contract(N(2)) : c.label === 'test T 1' ? CHECK([], { ran: false }) : c.kind === 'test' ? CHECK() : undefined)
    assert.equal(r.at(/^test/).length, 2); assert(!r.at(/^test T 2/)[0].prompt.includes('later run')); assert.equal(r.result.checked, 'passed'); assert.equal(r.result.clean, true)
  },
  'a check that was cut off keeps what it found: the causes are corrected, and it runs again with what had no result': async () => {
    let commits = 0
    const hang = finding('test/hang.sh', { severity: 'high', problem: 'HANGS' })
    const r = await run({ ...ARGS, check: 'x', findings: F(1) }, c => c.label === 'test T 1' ? CHECK([hang], { ran: false, left_out: ['test/other.sh: no result'] }) : c.kind === 'test' ? CHECK() : c.kind === 'commit' ? COMMIT({ head: `h${++commits + 1}` }) : undefined)
    assert.deepEqual(r.at(/^fix j2/).flatMap(c => c.writes), ['test/hang.sh']); const [one, two] = r.at(/^test/)
    assert(/A part that never|a part of it hangs/.test(one.prompt) && one.prompt.includes('find what it waits for')); assert(two.prompt.includes('Everything that has no result yet is run too') && two.prompt.includes('test/other.sh: no result') && two.prompt.includes('test/hang.sh'))
    assert.deepEqual(r.result.checks.map(x => [x.head, x.ran, x.passed, x.failures]), [['h2', false, false, 1], ['h3', true, true, 0]]); assert(r.logs.some(l => /was cut off, 1 causes/.test(l))); assert.equal(r.result.checked, 'passed'); assert.equal(r.result.clean, true)
    // A check that is cut off every time is a failed check, and what it found stays open.
    const none = await run({ ...ARGS, check: 'x', findings: F(1) }, c => c.kind === 'test' ? CHECK([], { ran: false, passed: true }) : undefined); assert.deepEqual(none.result.checks.map(x => [x.ran, x.passed]), [[false, false]]); assert.equal(none.result.checked, 'not run')
    const never = await run({ ...ARGS, check: 'x', findings: F(1) }, c => c.kind === 'test' ? CHECK([hang], { ran: false }) : undefined)
    assert.equal(never.at(/^test/).length, 3); assert.equal(never.result.checked, 'failed'); assert.equal(never.result.still_open.length, 1); assert.equal(never.result.clean, false)
  },
  'a check that was cut off before anything failed is no failure and no pass: what has no result is run next, three times at most': async () => {
    const short = CHECK([], { ran: false, passed: false, left_out: ['test/slow.sh: no result'] }), args = { ...ARGS, check: 'x', findings: F(1) }
    const r = await run(args, c => c.label === 'test T 1' ? short : c.kind === 'test' ? CHECK() : undefined)
    assert.equal(r.at(/^test/).length, 2); assert(r.at(/^test T 2/)[0].prompt.includes('later run') && r.at(/^test T 2/)[0].prompt.includes('test/slow.sh: no result')); assert.equal(r.at(/^commit/).length, 1); assert.equal(r.result.checked, 'passed'); assert.equal(r.result.clean, true)
    const never = await run(args, c => c.kind === 'test' ? short : undefined); assert.equal(never.at(/^test/).length, 3); assert.equal(never.result.checked, 'not run'); assert.equal(never.result.clean, false)
    // Beside the work it is tried again beside a later round.
    const early = await run({ ...ARGS, check: 'x {folder}' }, c => c.label === 'contract T' ? contract(N(2)) : c.label === 'review rules' || /^review fix j[12]/.test(c.label) ? found(finding('src/f1.ts')) : c.label === 'test T 1' ? short : c.kind === 'test' ? CHECK() : undefined)
    assert(early.at(/^commit T round 2/).length && early.at(/^test T 2/)[0].prompt.includes('test/slow.sh: no result')); assert.equal(early.result.clean, true)
  },
  'the agent that runs the check is told what counts as a run, to name what never started, and to end only the part that hangs': async () => {
    const p = (await run({ ...ARGS, check: 'x', findings: F(1) }, c => c.kind === 'test' ? CHECK() : undefined)).at(/^test/)[0].prompt
    for (const words of ['end only that part', 'also one that never started because a part before it failed', 'look there before you start anything', 'both runs together are then the check', 'not with Get-CimInstance']) assert(p.includes(words), words)
  },
  'after a check that failed, its causes are corrected, that is committed, and it runs again beside the next round; what it finds then gets a round of its own': async () => {
    let commits = 0
    const r = await run({ ...ARGS, tests: ['test/'], check: 'run-it {folder}' }, c => c.label === 'contract T' ? contract(N(4)) : c.label === 'review rules' ? found(finding('src/f1.ts')) : c.label === 'test T 1' ? CHECK([finding('src/f2.ts', { problem: 'ONE' })])
      : c.label === 'review fix j2' || c.label === 'review fix j2.1' ? found(finding('src/f3.ts')) : c.label === 'test T 2' ? CHECK([finding('src/f4.ts', { problem: 'TWO' })]) : c.kind === 'test' ? CHECK() : c.kind === 'commit' ? COMMIT({ head: `h${++commits + 1}` }) : undefined, { pace: (l, usual) => l === 'test T 2' ? 30 : usual })
    assert.deepEqual(r.at(/^commit/).map(c => c.label), ['commit T pieces', 'commit T round 2', 'commit T'])
    const [one, two, three] = r.at(/^test/), at = re => r.at(re)[0]
    assert(at(/^fix j2/).prompt.includes('ONE') && at(/^fix j2/).end <= at(/^commit T round 2/).start); assert(two.start >= at(/^commit T round 2/).end)
    assert(two.prompt.includes('beside the work: what 2 rounds corrected is in it') && two.prompt.includes('The commit to check: h3') && two.prompt.includes('diff --name-only h2 h3')); assert(at(/^fix j3/).start < two.end, 'nobody waits for it'); assert(at(/^fix j3/).start >= at(/^commit T round 2/).end)
    assert(at(/^fix j4/).prompt.includes('TWO') && at(/^fix j4/).start >= two.end); assert.equal(three.start >= at(/^commit T$/).end, true); assert(three.prompt.includes('on the finished work') && three.prompt.includes('diff --name-only h3 h4'))
    assert.deepEqual(r.result.checks.map(x => [x.head, x.early, x.passed]), [['h2', true, false], ['h3', true, false], ['h4', false, true]]); assert.equal(r.result.clean, true)
  },
  'the check runs beside later rounds only when the one before did not pass and a round is left for what it finds': async () => {
    const more = c => /^review fix j/.test(c.label) ? found(finding('src/f1.ts')) : undefined
    const good = await run({ ...ARGS, check: 'x {folder}' }, c => c.label === 'contract T' ? contract(N(2)) : c.label === 'review rules' ? found(finding('src/f1.ts')) : c.kind === 'test' ? CHECK() : more(c))
    assert.equal(good.at(/^commit T round/).length, 0); assert.equal(good.at(/^test/).length, 2); assert.equal(good.at(/^fix j\d/).length, 3)
    // The findings never end, and every check fails: the rounds stop all the same, and each check beside the work had a round after it.
    const bad = await run({ ...ARGS, check: 'x {folder}' }, c => c.label === 'contract T' ? contract(N(2)) : c.label === 'review rules' ? found(finding('src/f1.ts')) : c.kind === 'test' ? CHECK([finding('src/f2.ts', { problem: c.label })]) : more(c))
    const last = bad.calls.findIndex(c => c.label === 'commit T'), rounds = bad.calls.slice(0, last).filter(c => /^fix j\d+(\.1)?$/.test(c.label)).length; assert(rounds <= 5, `${rounds} rounds`)
    for (const t of bad.calls.slice(0, last).filter(c => c.kind === 'test')) assert(bad.at(/^fix j/).some(c => c.start >= t.end && c.prompt.includes(`problem: ${t.label}\n`)), `${t.label} has no round`)
    // One that did not run is tried again beside a later round.
    const deaf = await run({ ...ARGS, check: 'x {folder}' }, c => c.label === 'contract T' ? contract(N(2)) : c.label === 'review rules' ? found(finding('src/f1.ts')) : c.label === 'test T 1' ? CHECK([], { ran: false }) : c.kind === 'test' ? CHECK() : more(c))
    assert(deaf.at(/^test T 2/)[0].prompt.includes('beside the work')); assert(!deaf.at(/^test T 2/)[0].prompt.includes('later run')); assert.equal(deaf.result.checked, 'passed')
    // Findings that are given come from a check that failed: it runs again beside the second round.
    const given = await run({ ...ARGS, check: 'x {folder}', findings: F(2) }, c => c.label.startsWith('review fix j1') ? found(finding('src/f1.ts')) : c.kind === 'test' ? CHECK() : undefined)
    assert.deepEqual(given.at(/^commit/).map(c => c.label), ['commit T round 1', 'commit T']); assert.equal(given.at(/^test T 1/)[0].start < given.at(/^fix j2/)[0].end, true); assert.equal(given.result.clean, true)
    // One beside the work that passed is not repeated beside the rounds after it.
    const once = await run({ ...ARGS, check: 'x {folder}', findings: F(2) }, c => /^review fix j[12]/.test(c.label) ? found(finding('src/f1.ts')) : c.kind === 'test' ? CHECK() : undefined)
    assert(once.at(/^fix j3/).length); assert.deepEqual(once.at(/^commit/).map(c => c.label), ['commit T round 1', 'commit T'])
    // The fifth round is the last one, so nothing runs beside it that could find more: the last check does that.
    const tight = await run({ ...ARGS, records: ['docs/'], check: 'x {folder}' }, c => c.label === 'contract T' ? contract(N(2)) : c.label === 'review rules' || /^review fix j2/.test(c.label) ? found(finding('src/f1.ts')) : c.label === 'test T 1' || c.label === 'test T 2' ? CHECK([finding('src/f2.ts')])
      : /^review fix j4/.test(c.label) ? found(finding('docs/a.md')) : c.label === 'fix records1' ? FIX(c, { outside: [finding('src/f1.ts')] }) : c.kind === 'test' ? CHECK() : undefined)
    assert(tight.at(/^fix j5/).length); assert.deepEqual(tight.at(/^commit/).map(c => c.label), ['commit T pieces', 'commit T round 2', 'commit T']); assert.equal(tight.result.clean, true)
    const many = await run({ ...ARGS, check: 'x {folder}', findings: F(2) }, c => c.label === 'review fix j1' || c.label === 'review fix j1.1' ? found(...F(9)) : c.kind === 'test' ? CHECK() : undefined)
    assert.equal(many.at(/^commit T round 1/)[0].start, many.at(/^join j2/)[0].start, 'nobody waits for the commit while the findings are joined')
    const plain = await run({ ...ARGS, check: 'x', findings: F(2) }, c => c.label.startsWith('review fix j1') ? found(finding('src/f1.ts')) : c.kind === 'test' ? CHECK() : undefined)
    assert.equal(plain.at(/^commit/).length, 1); assert.equal(plain.at(/^test/).length, 1)
    // The same after a last check that failed: its causes are corrected first, and what their reviewer finds is corrected beside the next check.
    const late = await run({ ...ARGS, check: 'x {folder}', findings: F(1) }, c => c.label === 'test T 1' ? CHECK([finding('src/f5.ts')]) : c.label.startsWith('review fix j2') ? found(finding('src/f6.ts')) : c.kind === 'test' ? CHECK() : undefined)
    assert.deepEqual(late.at(/^commit/).map(c => c.label), ['commit T', 'commit T round 2', 'commit T 2']); assert.deepEqual(late.result.checks.map(x => x.early), [false, true, false]); assert.equal(late.result.clean, true)
    // Work that could not be committed is not checked beside the round, and the last check decides.
    const loose = await run({ ...ARGS, check: 'x {folder}', findings: F(2) }, c => c.label.startsWith('review fix j1') ? found(finding('src/f1.ts')) : c.label.startsWith('commit T round') ? COMMIT({ left: [' M src/f0.ts'] }) : c.kind === 'test' ? CHECK() : undefined)
    assert.deepEqual(loose.result.checks.map(x => x.early), [false]); assert.equal(loose.result.clean, true)
  },
  'what the check beside the work finds gets a round, and what that round leaves gets one too: the run ends clean when the last check passes': async () => {
    const done = new Set()
    const r = await run({ ...ARGS, check: 'x {folder}', findings: [finding('src/a.ts')] }, c => {
      if (c.label === 'review fix j1.1') return found(finding('src/a.ts', { problem: 'again' }))
      if (c.kind === 'fix') { c.writes.forEach(f => done.add(f)); return FIX(c, c.writes.includes('src/x.ts') ? { outside: [finding('src/caller.ts', { problem: 'CALLER' })] } : {}) }
      if (c.kind === 'commit') return COMMIT({ head: `h-${[...done].sort().join('+')}` })
      if (c.kind === 'test') { const h = /The commit to check: (\S+)\./.exec(c.prompt)[1]; return CHECK(['src/x.ts', 'src/caller.ts'].filter(f => !h.includes(f)).slice(0, 1).map(f => finding(f))) }
    })
    assert(r.at(/^fix j4/)[0].prompt.includes('CALLER')); assert.deepEqual(r.result.still_open, []); assert.equal(r.result.checked, 'passed'); assert.equal(r.result.clean, true)
  },
  'in the round before a check nothing waits, and a commit that was checked is not checked again beside the work': async () => {
    // A fault in the code and one in a test: both are corrected at once, because a check that runs before the second is corrected could only fail.
    const both = await run({ ...ARGS, tests: ['test/'], check: 'x {folder}', findings: [finding('src/a.ts'), finding('test/a.test.ts')] }, c => c.kind === 'test' ? CHECK() : undefined)
    assert.deepEqual(both.at(/^fix/).flatMap(c => c.writes).sort(), ['src/a.ts', 'test/a.test.ts']); assert(both.at(/^fix/).every(c => c.label.startsWith('fix j1'))); assert.equal(both.at(/^test/).length, 1); assert.equal(both.result.clean, true)
    // Nothing was changed, so the commit is the one that failed before.
    let asked = 0
    const same = await run({ ...ARGS, check: 'x {folder}', findings: F(1) }, c => /^fix j2/.test(c.label) ? FIX(c, { files: [] }, asked++ ? 'fixed' : 'not-done') : c.label === 'test T 1' ? CHECK([finding('src/f3.ts')]) : c.kind === 'test' ? CHECK() : c.kind === 'commit' ? COMMIT({ head: /round 2/.test(c.label) || c.label === 'commit T' ? 'h2' : 'h3' }) : undefined)
    assert(same.at(/^commit T round 2/).length); assert.deepEqual(same.result.checks.map(x => [x.head, x.early]), [['h2', false], ['h3', false]]); assert.equal(same.result.clean, true)
  },
  'a commit between two rounds that is refused: the fixers still read the last correction of files in other hands': async () => {
    const many = (f, t) => F(7, i => finding(f, { problem: `${t}${i}` }))
    const r = await run({ ...ARGS, check: 'x {folder}', findings: [...many('src/a.ts', 'a'), ...many('src/b.ts', 'b')] }, c => c.kind === 'fix' ? FIX(c, { files: c.writes.map(file => ({ file, before: 'x', after: `id-of-${file}-in-${c.label.slice(4, 6)}` })), outside: c.label.startsWith('fix j1') ? many(c.writes[0], 'more') : [] })
      : c.label === 'commit T round 1' ? COMMIT({ head: 'h0', left: [' M src/a.ts', ' M src/b.ts'], note: 'hook' }) : c.kind === 'test' ? CHECK() : undefined)
    assert(r.at(/^fix j2/).find(c => c.writes[0] === 'src/a.ts').prompt.includes('git -C C:/w/t show <id>: src/b.ts id-of-src/b.ts-in-j1')); assert.equal(r.result.checks.filter(x => x.early).length, 0)
  },
  'what a fixer that stopped has left is not committed before somebody has finished it': async () => {
    const r = await run({ ...ARGS, check: 'x {folder}', findings: F(2) }, c => /^fix j1/.test(c.label) ? null : /^review fix j2/.test(c.label) ? found(finding('src/f1.ts')) : c.kind === 'test' ? CHECK() : undefined)
    assert(r.at(/^fix j2/).length); assert.deepEqual(r.at(/^commit/).map(c => c.label), ['commit T round 2', 'commit T']); assert.equal(r.result.clean, true)
  },
  'the reviewer of a fault with several owners is asked the same, whichever owner is done last': async () => {
    const wide = finding('src/w0.ts', { also_files: F(19, i => `src/w${i + 1}.ts`) }), seen = []
    for (const slow of ['fix j1.1', 'fix j1.3']) seen.push((await run({ ...ARGS, findings: [wide] }, () => undefined, { pace: (l, usual) => l === slow ? 50 : usual })).at(/^review fix j1/)[0].prompt)
    assert(/owner of/.test(seen[0])); assert.equal(seen[0], seen[1])
  },
  'a writer of the records makes a new file only where the records are': async () => {
    const at = file => run({ ...ARGS, records: ['docs/'], findings: [finding('docs/a.md')] }, c => c.label === 'fix records1' ? FIX(c, { files: [{ file: 'docs/a.md', before: 'x', after: 'y' }, { file, before: 'none', after: 'z' }] }) : undefined)
    const good = await at('docs/new.md'), bad = await at('src/new.ts')
    assert(good.at(/^fix records1/)[0].prompt.includes('only where the record files are: docs/')); assert.equal(good.result.clean, true); assert(/src\/new\.ts/.test(bad.result.not_reviewed[0])); assert.equal(bad.result.clean, false)
  },
  'the last look at the decisions answers for the looks before it': async () => {
    const r = await run({ ...ARGS, decisions: 'd.md', findings: F(1) }, c => c.label === 'join last' ? { faults: [], decisions: [] } : c.kind === 'join' ? { faults: ids(c).map(i => ({ ids: [i], keep: i, shared: '' })), decisions: [finding('src/f1.ts', { problem: `decision of ${c.label}` })] } : undefined)
    assert.deepEqual(r.result.not_reviewed, []); assert.equal(r.result.clean, true)
  },
  'the commit between two rounds leaves the record files out, because their writer may be at work': async () => {
    const r = await run({ ...ARGS, records: ['docs/', 'C:\\w\\t\\limits.json', 'D:/other/list.md', '../beside/list.md'], check: 'x {folder}' }, c => c.label === 'contract T' ? contract(N(2)) : c.label === 'review rules' ? found(finding('src/f1.ts', { also_files: ['docs/a.md'] }), finding('docs/b.md')) : c.label === 'test T 1' ? CHECK([finding('src/f2.ts')]) : c.kind === 'test' ? CHECK()
      : /^review fix j2/.test(c.label) ? found(finding('src/f1.ts'), finding('docs/c.md')) : undefined, { pace: (l, usual) => l.startsWith('fix records') ? 200 : usual })
    const [between, last] = [r.at(/^commit T round 2/)[0], r.at(/^commit T$/)[0]], out = "-- . ':(exclude,icase)docs/' ':(exclude,icase)limits.json'"
    assert.equal(between.prompt.split(out).length, 3); assert(between.prompt.includes('Another agent may write the record files')); assert(!last.prompt.includes('exclude') && last.prompt.includes('No other agent writes in the folder now')); assert(!r.at(/^commit T pieces/)[0].prompt.includes('exclude'))
    assert(!/icase\)(D:|\.\.)/.test(between.prompt), 'git knows no path outside its folder')
    assert(r.at(/^fix records/).some(c => c.start < between.start && c.end > between.end), 'the writer was at work'); assert.equal(r.result.clean, true)
  },
  'the first agent learns how the check runs the tests, and cuts what would keep one builder longer than the others': async () => {
    const a = await run({ ...ARGS, check: 'run-it {folder} --as nobody' }, c => c.label === 'contract T' ? contract(N(2)) : c.kind === 'test' ? CHECK() : undefined), b = await run(ARGS, c => c.label === 'contract T' ? contract(N(2)) : undefined)
    const p = a.at(/^contract/)[0].prompt; assert(p.includes('run-it <a work tree of the step> --as nobody') && p.includes('the user') && p.includes('about 700 lines')); assert(!b.at(/^contract/)[0].prompt.includes('This check will run them'))
  },
  'what the last check finds is corrected by all owners at once, committed and checked again, also when the rounds before it are used up': async () => {
    let commits = 0
    const r = await run({ ...ARGS, check: 'x', findings: F(1) }, c => /^review fix j[123]/.test(c.label) ? found(finding('src/f0.ts')) : c.label === 'test T 1' ? CHECK(F(20, i => finding(`src/t${i}.ts`))) : c.kind === 'test' ? CHECK() : c.kind === 'commit' ? COMMIT({ head: `h${++commits + 1}` }) : undefined)
    const j4 = r.at(/^fix j4/); assert(j4.length > 1); assert.equal(new Set(j4.map(c => c.start)).size, 1); assert.deepEqual(r.result.checks.map(x => [x.head, x.passed]), [['h2', false], ['h3', true]]); assert.equal(r.result.head, 'h3'); assert.equal(r.result.checked, 'passed'); assert.equal(r.result.still_open.length, 1)
  },
  'a check that never passes stops after three runs, and its failures stay open': async () => {
    const r = await run({ ...ARGS, check: 'x', findings: F(1) }, c => c.kind === 'test' ? CHECK(F(1)) : undefined)
    assert.equal(r.at(/^test/).length, 3); assert.equal(r.at(/^fix/).length, 3); assert.equal(r.result.checked, 'failed'); assert.equal(r.result.still_open.length, 1); assert.equal(r.result.clean, false)
  },
  'a check that did not run, gave no answer, or says "failed" with no cause or "passed" with one: never clean': async () => {
    for (const [answer, checked] of [[CHECK([], { ran: false }), 'not run'], [null, 'not run'], [CHECK([], { passed: false }), 'failed'], [CHECK(F(1), { passed: true }), 'failed']]) {
      const r = await run({ ...ARGS, check: 'x', findings: F(1) }, c => c.kind === 'test' ? answer : undefined)
      assert.equal(r.result.checked, checked); assert.equal(r.result.clean, false)
    }
  },
  'no check runs on an incomplete build or on work that is not committed': async () => {
    const half = await run({ ...ARGS, check: 'x {folder}' }, c => c.label === 'contract T' ? contract(N(2)) : c.label.startsWith('build p1') ? null : undefined)
    const loose = await run({ ...ARGS, check: 'x', findings: F(1) }, c => c.kind === 'commit' ? null : undefined)
    for (const r of [half, loose]) { assert.equal(r.at(/^test/).length, 0); assert.equal(r.result.checked, 'not run'); assert.equal(r.result.clean, false) }
  },
  'the rules files are read by those who write or judge code, and the check of a single piece is offered only when there is one': async () => {
    const r = await run({ ...ARGS, rule_files: ['C:/r/RULES.md'], piece_check: 'bash piece.sh <files>' }, c => c.label === 'contract T' ? contract(N(2)) : c.label === 'review p1' ? found(finding('src/f1.ts')) : undefined)
    for (const [re, yes] of [[/^build p1/, true], [/^review p1/, true], [/^fix p1/, true], [/^contract/, true], [/^check contract/, true], [/^commit/, false]]) assert.equal(r.at(re)[0].prompt.includes('C:/r/RULES.md'), yes, String(re))
    assert(r.at(/^build p1/)[0].prompt.includes('bash piece.sh')); assert(!(await run(ARGS, c => c.label === 'contract T' ? contract(N(1)) : undefined)).at(/^build p1/)[0].prompt.includes('exception'))
  },
  'the reviewer of a correction sees every file that was changed: a test of the piece that no fault names, and what an owner did who leads none': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract([piece(1, { files: ['src/f1.ts', 'test/f1.test.ts'] })]) : c.label === 'review p1' ? found(finding('src/f1.ts')) : undefined)
    assert(r.at(/^review fix p1/)[0].prompt.includes('- test/f1.test.ts: git -C'))
    const wide = finding('src/w0.ts', { also_files: Array.from({ length: 11 }, (_, i) => `src/w${i + 1}.ts`), problem: 'wide' })
    const h = await run(ARGS, c => c.label === 'contract T' ? contract(N(1)) : c.label === 'review rules' ? found(wide) : /^fix j1/.test(c.label) && c.writes.includes('src/w9.ts') ? FIX(c, { files: [...c.writes.map(file => ({ file, before: 'a', after: 'b' })), { file: 'test/claimed.test.ts', before: 'none', after: 'c' }] }) : undefined)
    assert(h.at(/^fix j1/).length > 1); assert(h.at(/^review fix j1/).some(c => c.prompt.includes('test/claimed.test.ts')))
  },
  'a fixer that changes a file of somebody else is reported': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract(N(2)) : c.label === 'review p1' ? found(finding('src/f1.ts')) : c.label === 'fix p1' ? FIX(c, { files: [{ file: 'src/f1.ts', before: 'a', after: 'b' }, { file: 'src/f2.ts', before: 'a', after: 'b' }] }) : undefined)
    assert.equal(r.result.not_reviewed.length, 1); assert(/src\/f2\.ts, which fix p1 changed/.test(r.result.not_reviewed[0])); assert.equal(r.result.clean, false)
  },
  'the reviewer reads everything that was reported of a joined fault, and what stays open comes back finding by finding': async () => {
    const pair = c => c.kind === 'join' ? { faults: [{ ids: ids(c).slice(0, 2), keep: ids(c)[0], shared: '' }] } : undefined
    const r = await run({ ...ARGS, findings: F(9, i => finding(`src/f${i}.ts`, { problem: `fault ${i}` })) }, pair)
    assert(r.at(/^review fix/).some(c => c.prompt.includes('fault 0') && c.prompt.includes('also reported as (src/f1.ts): fault 1')))
    const left = await run({ ...ARGS, findings: F(9, i => finding(`src/f${i}.ts`, { problem: `fault ${i}` })) }, c => c.kind === 'fix' ? FIX(c, {}, 'not-done') : pair(c))
    assert.deepEqual(left.result.still_open.map(f => f.problem).sort(), F(9).map((_, i) => `fault ${i}`))
  },
  'a claim carries the name of its fixer, the same for the one that replaces it': async () => {
    const r = await run({ ...ARGS, findings: F(1) }, c => c.label === 'fix j1.1' ? null : undefined)
    const [a, b] = r.at(/^fix j1\.1/); assert.equal(b.label, 'fix j1.1 again'); for (const c of [a, b]) assert(c.prompt.includes('echo "fix j1.1" > C:/w/t-claims/h0/j1/N/by') && c.prompt.includes('with "fix j1.1" in it the file is yours already'))
  },
  'a fault whose cause is handed on is closed; one that is only said to be elsewhere goes back': async () => {
    const yes = await run({ ...ARGS, findings: F(1) }, c => c.label === 'fix j1.1' ? FIX(c, { outside: [finding('src/cause.ts', { for: 'j1.1' })] }, 'elsewhere') : undefined)
    assert.deepEqual(yes.at(/^fix/).map(c => c.writes), [['src/f0.ts'], ['src/cause.ts']]); assert.deepEqual(yes.result.fixes.map(f => f.outcome), ['passed on', 'fixed']); assert.equal(yes.result.clean, true)
    const no = await run({ ...ARGS, findings: F(1) }, c => c.label === 'fix j1.1' ? FIX(c, {}, 'elsewhere') : undefined)
    assert.deepEqual(no.at(/^fix/).map(c => c.writes), [['src/f0.ts'], ['src/f0.ts']])
    // A request that belongs to another fault does not close this one.
    const other = await run({ ...ARGS, findings: F(1) }, c => c.label === 'fix j1.1' ? FIX(c, { outside: [finding('src/caller.ts')] }, 'elsewhere') : undefined)
    assert(other.at(/^fix j2/).flatMap(c => c.writes).includes('src/f0.ts'))
  },
  'a fault only in tests waits one round when code changes, and not when there is none': async () => {
    const T = { ...ARGS, tests: ['test/'] }
    const r = await run({ ...T, findings: [...F(2), finding('test/a.test.ts'), finding('src/f3.ts', { also_files: ['test/b.test.ts'] })] }, () => undefined)
    assert.deepEqual(r.at(/^fix j2/).map(c => c.writes), [['test/a.test.ts']]); assert(!r.at(/^fix j1/).some(c => c.writes.includes('test/a.test.ts'))); assert(r.at(/^fix j1/).some(c => c.writes.includes('test/b.test.ts'))); assert.equal(r.result.clean, true)
    const only = await run({ ...T, findings: [finding('test/a.test.ts')] }, () => undefined); assert.equal(only.at(/^fix j1/).length, 1); assert.equal(only.at(/^fix/).length, 1)
  },
  'a second builder gets the report of the first, and both reports count': async () => {
    const b = (built, more) => ({ built, summary: '', plan_differences: [], open_items: [], outside: [], ...more })
    const r = await run(ARGS, c => c.label === 'contract T' ? contract(N(1)) : c.label === 'build p1' ? b(false, { outside: [finding('src/types.ts', { problem: 'contract wrong' })], open_items: ['O1'] }) : c.label === 'build p1 second' ? b(true, { open_items: ['O2'] }) : undefined)
    assert(r.at(/second$/)[0].prompt.includes('contract wrong')); assert.deepEqual(r.result.pieces[0].open_items, ['O1', 'O2']); assert.deepEqual(r.at(/^fix j1/)[0].writes, ['src/types.ts'])
  },
  'two pieces with one id are two pieces': async () => {
    const r = await run(ARGS, c => c.label === 'contract T' ? contract([piece(1), piece(1, { files: ['src/other.ts'] })]) : undefined)
    assert.deepEqual(r.at(/^build/).flatMap(c => c.writes).sort(), ['src/f1.ts', 'src/other.ts']); assert.equal(r.result.clean, true)
  },
  'what the early check found is kept when the run stops, and when it is only about record files a writer gets it': async () => {
    let over = false
    const stop = await run({ ...ARGS, check: 'x {folder}' }, c => { if (c.label === 'contract T') return contract(N(9)); if (c.label === 'test T 1') { over = true; return CHECK([finding('src/f2.ts', { problem: 'EARLY' })]) } if (over) return null }, { pace: l => l === 'test T 1' ? 1 : 9 })
    assert(stop.result.stopped_on); assert.deepEqual(stop.result.still_open.map(f => f.problem).filter(p => p === 'EARLY'), ['EARLY'])
    const rec = await run({ ...ARGS, check: 'x {folder}', records: ['limits.json'] }, c => c.label === 'contract T' ? contract(N(2)) : c.label === 'test T 1' ? CHECK([finding('limits.json')]) : c.kind === 'test' ? CHECK() : undefined)
    assert.equal(rec.at(/^fix records1$/).length, 1); assert(rec.at(/^fix records1$/)[0].end <= rec.at(/^commit T$/)[0].start); assert.equal(rec.result.clean, true)
  },
  'from the second round on, files are read in the folder, and those in the hands of others by the id of their last correction': async () => {
    const r = await run({ ...ARGS, findings: [...F(7, i => finding('src/a.ts', { problem: `a${i}` })), ...F(7, i => finding('src/b.ts', { problem: `b${i}` }))] }, c => c.kind === 'fix' ? FIX(c, { files: c.writes.map(file => ({ file, before: 'x', after: `id-of-${file}-in-${c.label.slice(4, 6)}` })), outside: c.label.startsWith('fix j1') ? F(7, i => finding(c.writes[0], { problem: `more ${i}` })) : [] }) : undefined)
    const one = r.at(/^fix j1/)[0].prompt, two = r.at(/^fix j2/).find(c => c.writes[0] === 'src/a.ts').prompt
    assert(one.includes('show h0:<path>. All other files')); assert(two.includes('but these with git -C C:/w/t show <id>: src/b.ts id-of-src/b.ts-in-j1')); assert(two.includes('Read files in the folder: it holds the corrections of earlier rounds'))
    const p = await run(ARGS, c => c.label === 'contract T' ? contract(N(1)) : undefined); assert(p.at(/^build p1/)[0].prompt.includes('read it as it was committed last, with git -C C:/w/t show h1:<path>'))
  },
  'a code fixer that changes a record file is reported, because its writer has it': async () => {
    const r = await run({ ...ARGS, records: ['docs/'], findings: [finding('src/a.ts'), finding('docs/UI.md')] }, c => c.label === 'fix j1.1' ? FIX(c, { files: [{ file: 'docs/UI.md', before: 'a', after: 'b' }] }) : undefined)
    assert(/docs\/UI\.md, which fix j1\.1 changed/.test(r.result.not_reviewed[0])); assert.equal(r.result.clean, false)
  },
  'a rejected finding leaves nothing in the records; a corrected one does, after its correction': async () => {
    const both = finding('src/f1.ts', { also_files: ['docs/L.md'], problem: 'the cap must be 5' }), go = outcome => run({ ...ARGS, records: ['docs/'] }, c => c.label === 'contract T' ? contract([piece(1)]) : c.label === 'review p1' ? found(both) : c.label === 'fix p1' ? FIX(c, {}, outcome) : undefined)
    const rejected = await go('rejected'), fixed = await go('fixed')
    assert.equal(rejected.at(/^fix records/).length, 0); assert.equal(rejected.result.clean, true)
    assert.equal(fixed.at(/^fix records1$/).length, 1); assert(fixed.at(/^fix records1$/)[0].start >= fixed.at(/^fix p1$/)[0].end); assert.equal(fixed.result.clean, true)
    const open = await run({ ...ARGS, records: ['docs/'], findings: [both] }, c => c.kind === 'fix' ? FIX(c, {}, 'nothing') : undefined); assert.deepEqual(open.result.still_open[0].also_files, ['docs/L.md'])
  },
  'a review may return as many findings as there are faults, and the joins are told what is already asked of the records': async () => {
    const r = await run({ ...ARGS, records: ['docs/'] }, c => c.label === 'contract T' ? contract(N(30)) : c.kind === 'build' ? { built: true, summary: '', plan_differences: [], open_items: [], outside: [finding('docs/REG.md', { problem: `entry of ${c.label}` })] } : c.label === 'review rules' ? found(...F(30, i => finding('src/hub.ts', { problem: `hub ${i}` }))) : undefined)
    assert(r.at(/^review fix j1/).some(c => c.prompt.includes('at most 34 findings'))); assert(r.at(/^review rules/)[0].prompt.includes('docs/REG.md: entry of build p7')); assert(r.at(/^review rules/)[0].prompt.includes('record files are being written'))
  },
  'tests are reviewed at the joins also when nobody says where they are': async () => {
    const r = await run({ ...ARGS, check: 'x {folder}' }, c => c.label === 'contract T' ? contract(N(2)) : c.kind === 'test' ? CHECK() : undefined); assert.equal(r.at(/^review tests$/).length, 1)
  },
  'a later check is given every failure of the one before': async () => {
    const r = await run({ ...ARGS, check: 'x', findings: F(1) }, c => c.label === 'test T 1' ? CHECK(F(30, i => finding(`test/t${i}.test.ts`)), { output: 'z'.repeat(5000) }) : c.kind === 'test' ? CHECK() : undefined)
    const p = r.at(/^test T 2/)[0].prompt; assert(F(30, i => `test/t${i}.test.ts`).every(f => p.includes(f)))
  },
  'the last commit fails for a reason that was told: the result says it, and does not advise to resume': async () => {
    const hook = await run({ ...ARGS, findings: F(1) }, c => c.kind === 'commit' ? COMMIT({ left: ['M  src/f0.ts'], note: 'pre-commit hook failed' }) : undefined)
    assert(/1 files were left\. pre-commit hook failed/.test(hook.result.stopped_on)); assert(/by hand/.test(hook.result.go_on)); const none = await run({ ...ARGS, findings: F(1) }, c => c.kind === 'commit' ? null : undefined); assert(/resumeFromRunId/.test(none.result.go_on))
  },
  'the last check is told what the early one left out': async () => {
    const r = await run({ ...ARGS, check: 'x {folder}' }, c => c.label === 'contract T' ? contract(N(2)) : c.label === 'test T 1' ? CHECK([], { left_out: ['test/registry.test.ts: not written yet'] }) : c.kind === 'test' ? CHECK() : undefined)
    assert(r.at(/^test T 2/)[0].prompt.includes('left out as "not written yet" or without a result: test/registry.test.ts'))
  },
  'decisions reach fixers and reviewers, and when the last look still found one the run is not clean': async () => {
    const r = await run({ ...ARGS, decisions: 'C:/x/decisions.md', findings: F(1) }, c => c.kind === 'join' ? { faults: [], decisions: [finding('src/f1.ts', { problem: 'decision 7' })] } : undefined)
    assert(r.at(/^(review )?fix/).every(c => c.prompt.includes('C:/x/decisions.md'))); assert.equal(r.at(/^join/).length, 4); assert.equal(r.result.clean, false); assert(/decisions/.test(r.result.not_reviewed[0]))
  },
  'the same answers give the same questions, however long each agent takes: a resumed run finds its agents in the record': async () => {
    const pieces = N(12, i => ({ files: [`src/f${i}.ts`, `src/g${i}.ts`], critical: i % 5 === 0 }))
    const answer = c => {
      const n = [...c.label].reduce((a, x) => (a * 31 + x.charCodeAt(0)) % 997, 7), piece = /^review p(\d+)$/.exec(c.label), f = `src/f${piece ? piece[1] : n % 12 + 1}.ts`
      if (c.label === 'contract R') return contract(pieces)
      if (c.kind === 'questions') return Q('one', 'two', 'three')
      if (c.kind === 'build') return { built: true, summary: 's', plan_differences: [], open_items: [], outside: n % 3 ? [] : [finding(f, { problem: `asked by ${c.label}`, also_files: ['docs/A.md'] })] }
      if (piece && n % 3 === 0) return found(finding('docs/D.md', { problem: `noted by ${c.label}` }), finding(f, { problem: `seen by ${c.label}` }))
      if (c.kind === 'review') return n % 2 ? found(finding(f, { problem: `seen by ${c.label}`, also_files: n % 5 ? [] : [`src/g${n % 7 + 1}.ts`, 'docs/B.md'] })) : found()
      if (c.kind === 'fix') return FIX(c, { outside: n % 4 ? [] : [finding(n % 8 ? f : 'docs/C.md', { problem: `asked by ${c.label}` })] }, ['fixed', 'fixed', 'fixed', 'nothing', 'rejected'][n % 5])
      if (c.kind === 'commit') return COMMIT({ head: `head-of-${c.label.replace(/ /g, '-')}` })
      if (c.kind === 'test') return CHECK(c.label === 'test R 1' ? [finding('src/f2.ts', { problem: 'early' })] : [])
    }
    const seen = []
    for (let k = 0; k < 12; k++) {
      let x = k + 1; const r = await run({ ...ARGS, id: 'R', records: ['docs/'], check: 'x {folder}' }, answer, { cap: k % 2 ? 6 : 22, pace: () => { x = (x * 48271) % 2147483647; return 1 + x % (k % 3 ? 9 : 60) } })
      seen.push(JSON.stringify(Object.entries(Object.fromEntries(r.calls.map(c => [c.label, c.prompt]))).sort()))
    }
    for (let k = 1; k < seen.length; k++) if (seen[k] !== seen[0]) { const [a, b] = [JSON.parse(seen[0]), JSON.parse(seen[k])], i = a.findIndex(([l, p], i) => !b[i] || b[i][0] !== l || b[i][1] !== p); assert.fail(`run ${k} differs at ${a[i] && a[i][0]} / ${b[i] && b[i][0]}`) }
  },
  'three hundred runs with random answers and failures: every finding ends somewhere, the run ends, and clean is never said of a run that is not': async () => {
    for (let first = Number(process.env.FROM) || 1, seed = first; seed < first + (Number(process.env.SEEDS) || 300); seed++) {
      let x = seed * 7919; const rnd = n => { x = (x * 48271) % 2147483647; return x % n }, one = a => a[rnd(a.length)]
      const all = ['src/a.ts', 'src/B.ts', './src/c.ts', 'C:\\w\\t\\src\\d.ts', 'src/e.ts', 'test/a.test.ts', 'test/b.test.ts', 'docs/A.md', 'docs/B.md', 'gen/x.ts', 'src/new.ts'], fail = one([0, 0, 0, 3, 5, 12]), made = []
      const some = (who, most) => Array.from({ length: rnd(most + 1) }, (_, i) => { const f = finding(one(all), { also_files: Array.from({ length: rnd(4) }, () => one(all)), problem: `<${who}:${i}>`, severity: one(['high', 'medium', 'low']), ...(rnd(9) ? {} : { critical: true }) }); made.push(f); return f })
      const given = rnd(2) ? some('given', 40) : undefined, files = all.filter(f => !/docs|gen/.test(f))
      const args = { ...ARGS, records: ['docs/'], tests: ['test/'], generated: ['gen/'], generate: 'g', ...(given ? { findings: given } : {}), ...(rnd(2) ? { check: 'x {folder}' } : {}), ...(rnd(3) ? {} : { decisions: 'd.md' }) }
      let failed = 0
      const r = await run(args, c => {
        if (fail && !c.label.startsWith('contract') && rnd(fail) === 0) { failed++; return null }
        if (c.kind === 'contract') return contract(files.map((f, i) => piece(i, { files: [f], needs: rnd(4) ? [] : [`p${rnd(6)}`], critical: !rnd(6) })))
        if (c.kind === 'questions') return Q(...['x', 'y', 'z'].slice(rnd(4)))
        if (c.kind === 'build') return { built: Boolean(rnd(12)), summary: 's', plan_differences: [], open_items: [], outside: some(c.label, 2) }
        if (c.kind === 'review' || c.label.startsWith('check contract')) { const l = some(c.label, rnd(3) ? 0 : 4); return { findings: l, count: l.length + (rnd(15) ? 0 : 1), covered: '' } }
        if (c.kind === 'join') { const i = ids(c), g = []; i.forEach(id => rnd(3) && g.length ? one(g).push(id) : g.push([id])); return { faults: g.filter(() => rnd(9)).map(l => ({ ids: l, keep: one(l), shared: '', without: rnd(3) ? [] : [{ file: one(all), reason: 'r' }] })), decisions: rnd(5) ? [] : some(c.label, 1) } }
        if (c.kind === 'fix') return { results: ids(c).filter(() => rnd(12)).map(id => ({ id, outcome: one(['fixed', 'fixed', 'fixed', 'nothing', 'elsewhere', 'rejected', 'not-done']), note: 'n' })), files: c.writes.map(file => ({ file, before: 'a', after: 'b' })), outside: some(c.label, rnd(3) ? 0 : 2) }
        if (c.kind === 'commit') return COMMIT({ generated: Boolean(rnd(15)), head: rnd(6) ? `h-${c.label.replace(/ /g, '-')}` : 'h2', left: /round/.test(c.label) && !rnd(5) ? ['?? x'] : [] })
        if (c.kind === 'test') return rnd(8) ? CHECK(some(c.label, rnd(2) ? 0 : 3)) : CHECK(some(c.label, 2), { ran: false, left_out: rnd(2) ? [] : ['x: no result'] })
      }, { cap: 3 + rnd(20), pace: () => 1 + rnd(30) })
      const R = r.result, end = JSON.stringify([R.fixes, R.still_open]), inPrompt = r.calls.map(c => c.prompt).join('')
      const onlyGenerated = f => [f.file, ...f.also_files].every(p => /gen/.test(p))
      // What a check beside the work finds in the code has a round after it, whatever else the run still does.
      const besides = new Set(r.calls.filter(c => c.kind === 'test' && !c.prompt.includes('on the finished work')).map(c => c.label))
      for (const f of made) if (besides.has(/^<(.*):\d+>$/.exec(f.problem)[1]) && !R.stopped_on && [f.file, ...f.also_files].some(p => !/gen|docs/.test(p))) assert(r.calls.some(c => c.kind === 'fix' && c.prompt.includes(f.problem)), `seed ${seed}: ${f.problem} had no round`)
      for (const f of made) if (!onlyGenerated(f) && !end.includes(f.problem)) assert.fail(`seed ${seed}: ${f.problem} ${f.file} is lost (stopped: ${R.stopped_on}; asked about: ${inPrompt.includes(f.problem)})`)
      if (R.clean) { assert(!R.stopped_on && !R.still_open.length && !R.not_built.length && !R.not_reviewed.length && (!args.check || R.checked === 'passed'), `seed ${seed}: clean`); for (const f of R.fixes) assert(f.outcome !== 'not-done' || R.fixes.filter(g => g.problem === f.problem).pop().outcome !== 'not-done', `seed ${seed}: ${f.problem} was never done`) }
    }
  },
  'a decision that comes after the last round stands in still_open, and the run is not clean': async () => {
    const late = c => c.label === 'join last' ? { faults: [], decisions: [finding('src/f1.ts', { problem: 'decision 9' })] } : c.kind === 'join' ? { faults: [], decisions: [] } : c.kind === 'test' ? CHECK([]) : undefined
    const r = await run({ ...ARGS, decisions: 'C:/x/decisions.md', check: 'npm test', findings: F(1) }, late)
    assert.equal(r.result.clean, false); assert.deepEqual(r.result.still_open.map(f => f.problem), ['decision 9']); assert(r.at(/^join last/)[0].start >= Math.max(...r.at(/^test/).map(c => c.end)))
    const none = await run({ ...ARGS, decisions: 'C:/x/decisions.md', check: 'npm test', findings: F(1) }, c => c.label === 'join last' ? { faults: [], decisions: [] } : late(c)); assert.equal(none.result.clean, true)
    const dead = await run({ ...ARGS, decisions: 'C:/x/decisions.md', check: 'npm test', findings: F(1) }, c => /^join last/.test(c.label) ? null : late(c)); assert.equal(dead.result.clean, false)
  },
  'a late decision that asks only for the record files is not lost either': async () => {
    const r = await run({ ...ARGS, decisions: 'd.md', records: ['docs/'], findings: F(1) }, c => c.label === 'join last' ? { faults: [], decisions: [finding('docs/a.md', { problem: 'LATE' })] } : undefined)
    assert.deepEqual(r.result.still_open.map(f => f.problem), ['LATE']); assert.equal(r.result.clean, false)
  },
  'a batch of faults needs no plan, and no agent is sent to one': async () => {
    let more = 1 // the reviewer of the first correction finds one more fault on the critical path
    const r = await run({ ...ARGS, plan: undefined, findings: [finding('src/a.ts'), finding('src/b.ts', { critical: true })] }, c => /^review fix/.test(c.label) && more-- > 0 ? found(finding('src/b.ts', { problem: 'new' })) : undefined)
    assert.equal(r.result.clean, true, JSON.stringify(r.result).slice(0, 400)); assert.equal(r.at(/^fix/).length, 2, r.calls.map(c => c.label).join('; '))
    for (const c of r.calls) assert((c.kind === 'commit' || c.prompt.includes('There is no plan')) && !c.prompt.includes('Read the plan'), c.label)
    await assert.rejects(run({ ...ARGS, plan: undefined }, () => null), /"plan" is missing/)
  },
  'a piece check may run tests: builders and fixers get it as it was given, and those who read do not run anything': async () => {
    const r = await run({ ...ARGS, piece_check: 'npm test -- <own test files>' }, c => c.label === 'contract T' ? contract(N(2)) : c.label === 'review p1' ? found(finding('src/f1.ts')) : undefined)
    assert(r.at(/^(build|fix)/).length >= 3 && r.at(/^(build|fix)/).every(c => c.prompt.includes('npm test -- <own test files>'))); assert.equal(r.result.clean, true)
  },
  'every agent of every kind is told once never to end a process by its name': async () => {
    for (const types of [true, false]) {
      const r = await run({ ...ARGS, rule_files: ['/r/RULES.md'], check: 'npm test' }, c => {
        if (c.kind === 'contract') return contract([0, 1, 2].map(i => piece(i, { critical: i === 1 })))
        if (c.label === 'review p0') { const l = Array.from({ length: 9 }, (_, i) => finding(`src/f${i % 3}.ts`, { problem: `bad ${i}` })); return { findings: l, count: l.length, covered: '' } }
        if (/^review /.test(c.label) && !/^review (p|fix)/.test(c.label)) { const l = Array.from({ length: 9 }, (_, i) => finding(`src/f${i % 3}.ts`, { problem: `join ${c.label} ${i}` })); return { findings: l, count: l.length, covered: '' } }
        if (c.kind === 'test') return CHECK([])
      }, { types })
      const kinds = new Set(r.calls.map(c => c.kind))
      for (const k of ['contract', 'questions', 'build', 'review', 'join', 'fix', 'commit', 'test']) assert(kinds.has(k), `no ${k} in this run: ${[...kinds]}`)
      for (const c of r.calls) assert.equal(c.prompt.split('Never end processes by their name').length, 2, c.label)
    }
  },
  'no contract: it stops and says so; a missing argument is refused': async () => {
    const r = await run(ARGS, () => null)
    assert.equal(r.result.clean, false); assert(r.result.stopped_on); assert.deepEqual(r.calls.map(c => c.label), ['questions T', 'questions T again', 'contract T', 'contract T again'])
    await assert.rejects(run({ ...ARGS, model: undefined }, () => null), /"model" is missing/)
  },
}
;(async () => {
  let bad = 0
  for (const [name, f] of Object.entries(cases)) try { await f(); console.log('ok    ', name) } catch (e) { bad++; console.log('FAILED', name, '\n       ', String(e.message).split('\n').slice(0, 9).join('\n        ')) }
  console.log(bad ? `${bad} of ${Object.keys(cases).length} failed` : `all ${Object.keys(cases).length} passed`)
  process.exit(bad ? 1 : 0)
})()
