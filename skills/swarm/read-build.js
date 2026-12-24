export const meta = {
  name: 'read-finished-build',
  description: 'Independent readers go through every program of a finished swarm build, one reader for each piece, and each finding is tested by a fresh agent',
  phases: [
    { title: 'Read', detail: 'one reader for each piece, none knows how the piece was checked during the build' },
    { title: 'Test', detail: 'a fresh agent tries to refute the findings of one reader, as soon as they are there' },
    { title: 'Confirm', detail: 'two more look at what is confirmed on money, data safety or formats' },
  ],
}
// swarm: one reader for each piece of the build, and the agent that tests its findings starts when that reader is done; nothing waits for all

// args: { folder, head, base, repo, plan: [paths], rules, rule_files, model, known: [text], pieces: [{ id, title, files, critical, look, earlier }] }
// look: what a view across several parts looks for, in place of the usual list. earlier: findings of a reviewer whose correction was cut off.
const A = typeof args === 'string' ? JSON.parse(args) : args
for (const k of ['folder', 'head', 'base', 'repo', 'plan', 'pieces']) if (!A || !A[k]) throw new Error(`read-build: the argument "${k}" is missing`)
const S = { type: 'string' }
const obj = (properties, optional = []) => ({ type: 'object', properties, required: Object.keys(properties).filter(k => !optional.includes(k)) })
const FOUND = obj({
  findings: { type: 'array', items: obj({ severity: { type: 'string', enum: ['high', 'medium', 'low'] }, file: S, line: { type: 'integer' }, problem: S, evidence: S, shows: S, fix: S, also_files: { type: 'array', items: S } }, ['also_files']) },
  count: { type: 'integer' }, covered: S })
const JUDGED = obj({ verdicts: { type: 'array', items: obj({ id: S, real: { type: 'boolean' }, severity: { type: 'string', enum: ['high', 'medium', 'low'] }, reason: S, fix_breaks: S, better_fix: S }, ['fix_breaks', 'better_fix']) } })

// Agents of this type start with about 7,000 tokens in place of 55,000, but without the project's rules: so they are used only when
// `rule_files` names those. A session that does not know the type uses the usual one.
let small = (A.rule_files || []).length > 0, misses = 0, stopped = false
const once = async (prompt, opts) => {
  const typed = small
  try { return await agent(prompt, { model: A.model || 'opus', effort: 'high', ...(typed ? { agentType: 'swarm:reader' } : {}), ...opts }) } catch (e) {
    if (!typed || !/agent type .*not found/i.test(String(e && e.message))) { log(`${opts.label}: ${String(e && e.message).slice(0, 160)}`); return null }
    if (small) log('this session does not know the agent type swarm:reader, so the agents start with the full text')
    small = false
    return once(prompt, opts)
  }
}
const ask = async (prompt, opts) => {
  // serial: the second try starts only when the first one gave no answer
  for (const again of [false, true]) {
    if (stopped) return null
    const r = await once(prompt, again ? { ...opts, label: `${opts.label} again` } : opts)
    misses = r ? 0 : misses + 1
    if (misses >= 6 && !stopped) { stopped = true; log('six agents in a row gave no answer, as at a usage limit: nothing more is started') }
    if (r) return r
  }
  return null
}

const COMMON = `${(A.rule_files || []).length ? `First read the project's rules, once and in full: ${A.rule_files.join(', ')}.\n\n` : ''}Repo: ${A.repo}
The folder: ${A.folder}, at commit ${A.head}. It is a copy for this reading and nobody changes it. Its step began at commit ${A.base}. The plan: ${A.plan.join(', ')}.
You only read. Run no program and no test of it, no Python and no PowerShell, not even one line and not in a copy: this computer is somebody's workplace, and starts of programs have jammed it. In the shell use only git, grep, sed, head, tail and cat. No contact with any server and no network. Never read or print a key file. What only a run could settle, you name in the finding.
Read what you need and no more: search first, read with an offset and a limit, cut long output.
${A.rules ? `\nRules of the project that bear on this work:\n${A.rules}\n` : ''}`

const readPrompt = p => `You are the first person outside the team who reads this part of a finished program. Find what is wrong in it.
${COMMON}
${p.look ? `Your view, across several parts: ${p.title}. ${p.look}\nThe files: ${p.files.join(', ')}. Each part has a reader of its own, so report only what shows when they are read together.` : `Your part: ${p.id}, "${p.title}". Its files: ${p.files.join(', ')}. Read them completely, then what they call and who calls them as far as you need it, and the part of the plan that they carry out.`}
${(p.earlier || []).length ? `
An earlier reviewer reported the points below, and their correction was cut off in the middle. Look at each in the code as it stands: report it when it is not gone, or when half a correction left something worse. Say in covered which of them are gone.${p.earlier.map((f, i) => `\n(${i + 1}) [${f.severity}] ${f.file}${f.line ? ` line ${f.line}` : ''}: ${f.problem} Fix: ${f.fix}`).join('')}
` : ''}
Look for what would go wrong when somebody uses it: wrong logic, a missed case (an empty, cut or late answer, a second call at the same time, a stop in the middle, a missing file, a name with a space), an error that is swallowed, a check that can pass without having checked, two parts that do not agree on a name, unit or format, a point of the plan that is not there or is done differently, a message or document that says something the program does not do. For a test helper: a case in which it says yes although the program is wrong.
Report only what you can show in the code: the line, the words, and in "shows" the concrete input or state and what then happens. No style, no wishes, no "could be clearer". At most ${8 + (p.earlier || []).length}, the most important first. An empty list is a good answer.
${(A.known || []).length ? `Known already, so do not report it again:${A.known.map(k => `\n- ${k}`).join('')}\n` : ''}severity: high when it loses or doubles something, stops the work or lets something dangerous through; medium when a case that will happen gives a wrong result; low for the rest.
Return findings, count (how many findings the list holds) and covered (what you read, in one or two sentences).`

const testPrompt = (p, items, lens) => `You test findings that somebody else reported on one part of a finished program. Try to refute each one.
${COMMON}
The part: ${p.id}, "${p.title}" (${p.files.join(', ')}). Reading is all you do: run nothing of it.
${lens}
Open the code for every finding. real is true only when the code or the plan shows it and the state it names can happen. When you are not sure after looking, answer real false and say what is missing. Give the severity as you see it: high when it loses or doubles something, stops the work or lets something dangerous through; medium when a case that will happen gives a wrong result; low for the rest.
${items.map(f => `- id ${f.id} [${f.severity}] ${f.file} line ${f.line}\n  problem: ${f.problem}\n  evidence: ${f.evidence}\n  how it shows: ${f.shows}\n  proposed fix: ${f.fix}`).join('\n')}
Return one verdict for every id: real, severity, reason (at most 60 words, with what you read), fix_breaks when the proposed fix would break a caller, a test or a rule, and better_fix only when the proposed one is wrong.`
const LENS = {
  test: 'Begin with the strongest reason why the finding could be wrong: a check elsewhere, a caller that never does this, a decision in the plan.',
  code: 'Read the cited lines, their callers and the tests. Is the problem there exactly as the finding says?',
  effects: 'Take the state that the finding names and follow it through the program step by step until its effect. Does the effect really come?',
}

const verdicts = async (p, items, lens, label, phase) => {
  const a = await ask(testPrompt(p, items, LENS[lens]), { label, phase, schema: JUDGED })
  // A plain object: parallel() hands back a copy, and a Map does not come through it.
  return Object.fromEntries((a ? a.verdicts : []).map(v => [v.id, v]))
}

const results = await pipeline(A.pieces,
  async p => {
    const one = await ask(readPrompt(p), { label: `read ${p.id}`, phase: 'Read', schema: FOUND })
    if (!one) return { id: p.id, read: false, findings: [] }
    // A reader once handed in an empty list although it had ten findings.
    const two = one.count > one.findings.length ? await ask(readPrompt(p), { label: `read ${p.id} once more`, phase: 'Read', schema: FOUND }) : null
    const all = [...one.findings, ...(two ? two.findings : [])]
    return { id: p.id, read: true, covered: one.covered, findings: all.map((f, i) => ({ ...f, id: `${p.id}.${i + 1}` })) }
  },
  async (r, p) => {
    if (!r.findings.length) return r
    const v = await verdicts(p, r.findings, 'test', `test ${p.id}`, 'Test')
    for (const f of r.findings) f.votes = v[f.id] ? [v[f.id]] : []
    // What somebody will act on where money, data or formats are at stake gets two more readers, and the majority decides.
    const heavy = p.critical ? r.findings.filter(f => f.votes[0] && f.votes[0].real) : []
    if (heavy.length) {
      const more = await parallel(['code', 'effects'].map(l => () => verdicts(p, heavy, l, `confirm ${p.id} ${l}`, 'Confirm')))
      for (const f of heavy) for (const m of more) if (m && m[f.id]) f.votes.push(m[f.id])
    }
    for (const f of r.findings) {
      const yes = f.votes.filter(v => v.real).length
      f.confirmed = f.votes.length > 0 && yes * 2 > f.votes.length
      f.judged = f.votes.length > 0
    }
    return r
  })

const out = results.map((r, i) => r || { id: A.pieces[i].id, read: false, findings: [] })
const count = list => list.reduce((n, r) => n + r.findings.filter(f => f.confirmed).length, 0)
log(`${out.filter(r => r.read).length} of ${out.length} pieces read, ${out.reduce((n, r) => n + r.findings.length, 0)} findings, ${count(out)} confirmed`)
// The confirmed ones in the form that swarm-build.js takes as findings, the most serious first.
const plain = f => String(f).replace(/\\/g, '/').replace(/^\/([a-z])\//i, '$1:/').replace(/:\d+(-\d+)?$/, ''), ROOT = plain(A.folder).replace(/\/$/, '')
const rel = f => { const p = plain(f); return p.toLowerCase().startsWith(ROOT.toLowerCase() + '/') ? p.slice(ROOT.length + 1) : p }
const RANK = ['high', 'medium', 'low'], distinct = list => [...new Set(list.filter(Boolean))]
const findings = out.flatMap((r, i) => r.findings.filter(f => f.confirmed).map(f => {
  // The severity that at least half of those who confirmed it gave it, or a higher one.
  const given = f.votes.filter(v => v.real).map(v => RANK.indexOf(v.severity)), better = distinct(f.votes.map(v => v.better_fix)), breaks = distinct(f.votes.map(v => v.fix_breaks))
  return { severity: RANK.find((_, n) => given.filter(g => g <= n).length * 2 >= given.length), file: rel(f.file), also_files: distinct((f.also_files || []).map(rel)).filter(x => x !== rel(f.file)), line: f.line, ...(A.pieces[i].critical ? { critical: true } : {}),
    problem: `(${f.id}) ${f.problem}`, evidence: `${f.evidence} How it shows: ${f.shows}`, fix: `${f.fix}${better.length ? ` A checker's better way: ${better.join(' Or: ')}` : ''}${breaks.length ? ` Watch out: ${breaks.join(' ')}` : ''}` }
})).sort((a, b) => RANK.indexOf(a.severity) - RANK.indexOf(b.severity))
return {
  head: A.head, findings, not_read: out.filter(r => !r.read).map(r => r.id), not_judged: out.flatMap(r => r.findings).filter(f => !f.judged).map(f => f.id), stopped,
  pieces: out.map((r, i) => ({ id: r.id, critical: Boolean(A.pieces[i].critical), files: A.pieces[i].files, covered: r.covered, findings: r.findings })),
}
