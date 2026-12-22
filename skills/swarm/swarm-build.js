export const meta = {
  name: 'swarm-build',
  description: 'Build one plan step with as many builders at once as it allows: the shared interfaces are written first, every file then has one builder, and each piece is reviewed and fixed the moment it is built',
  phases: [
    { title: 'Contract', detail: 'one agent writes the names, types and stubs the pieces share, and cuts the step into pieces' },
    { title: 'Build', detail: 'one builder per piece, all at once, in one folder; no file has two builders' },
    { title: 'Review', detail: 'each piece as soon as it is built, then the joins between pieces, split by area' },
    { title: 'Check', detail: 'one checker for a low finding, three for the rest' },
    { title: 'Fix', detail: 'one fixer per group of files, all groups at once' },
    { title: 'Commit', detail: 'one agent commits; no builder touches git' },
    { title: 'Test', detail: 'one agent runs the check command on the finished work; its failures are fixed at once and it runs again' },
  ],
}
// swarm: the contract agent cuts the step by file, so a piece waits for another only where the contract cannot stand in for it

// The swarm build (skill: swarm). The arguments:
//   id           short name of the step, used in labels
//   plan         path of the plan
//   folder       the one work tree of this build, already made, clean, on `branch`
//   branch       its branch
//   base         the commit the folder stands at when the run starts
//   model        model of every builder, reviewer, checker and fixer
//   light_model  model of the commit agent
//   repo, rules, notes   optional text for every agent: what the repo is, its rules, decisions newer than the plan
//   records      optional: files, and folders that end in "/", that hold registers, counts, change logs and documents of
//                the whole step. Nearly every change asks for a line there, so no builder writes them: the requests are gathered,
//                and one writer at a time puts them in, beside the work on the code
//   tests        optional: the test files and folders, in the same form. An older test that a change makes wrong is corrected once,
//                when the code is final, several files to one fixer
//   check        optional: the command that shows whether the finished work holds (type check, lint and the tests that cover the
//                change), and how to choose those tests. It runs when everything is written and committed, one run at a time; its
//                failures are fixed like findings, and it runs again, at most CHECKS times. Not the place for a whole suite
//   critical     optional: true puts the whole step on the critical-path rules; use it only when every file is on such a path
//   findings     optional: skip the build and fix these, all file groups at once (for example the failures of the test phase);
//                each is { severity, file, also_files, problem, evidence, fix, critical }
// A stopped run is started again with resumeFromRunId. The folder keeps every piece's work, and a builder that starts again
// on a piece goes on from what is in its files.
const A = typeof args === 'string' ? JSON.parse(args) : args
for (const k of ['id', 'plan', 'folder', 'branch', 'base', 'model', 'light_model']) if (!A || !A[k]) throw new Error(`swarm-build: the argument "${k}" is missing`)
const HIGH = { model: A.model, effort: 'high' }
const MEDIUM = { model: A.model, effort: 'medium' }
const LIGHT = { model: A.light_model, effort: 'low' }
const ROUNDS = 3
const CHECKS = 3

const once = async (prompt, opts) => { try { return await agent(prompt, opts) } catch (e) { return null } }
// An agent that gives no answer is replaced once.
const ask = async (prompt, opts) => (await once(prompt, opts)) ||
  once(`An earlier agent on this job stopped before it answered. If your files hold unfinished work, it is that agent's: go on from it.\n\n${prompt}`, { ...opts, label: `${opts.label} again` })

// ---- files and their owners
const ROOT = A.folder.replace(/\\/g, '/').replace(/\/$/, '')
const path = f => { const p = String(f).replace(/\\/g, '/'); return (p.toLowerCase().startsWith(ROOT.toLowerCase() + '/') ? p.slice(ROOT.length + 1) : p).replace(/^\.\//, '') }
const key = f => path(f).toLowerCase()
const filesOf = f => [f.file, ...(f.also_files || [])].map(path)

// The record files are written once, at the end. What a finding asks of them goes to the ledger; what it asks of other files stays.
const RECORDS = (A.records || []).map(key)
const TESTS = (A.tests || []).map(key)
const within = (list, f) => list.some(r => r.endsWith('/') ? key(f).startsWith(r) : key(f) === r)
const isRecord = f => within(RECORDS, f)
const ledger = [], testWork = []
// A finding that asks only for changes in tests waits until the code is final.
const withoutTests = list => list.filter(f => !filesOf(f).every(x => within(TESTS, x)) || !testWork.push({ ...f, sure: true }))
const withoutRecords = list => list.flatMap(f => {
  const [rec, rest] = [filesOf(f).filter(isRecord), filesOf(f).filter(x => !isRecord(x))]
  if (!rec.length) return [f]
  ledger.push({ ...f, file: rec[0], also_files: rec.slice(1), line: undefined, sure: true })
  return rest.length ? [{ ...f, file: rest[0], also_files: rest.slice(1) }] : []
})

// Items that share a file end up in one group, so that two groups never change the same file.
function groupByFiles(items, files) {
  let groups = []
  for (const it of items) {
    const mine = files(it)
    const hit = groups.filter(g => mine.some(f => g.keys.has(key(f))))
    const all = [...new Map([...hit.flatMap(g => g.files), ...mine].map(f => [key(f), f])).values()]
    groups = groups.filter(g => !hit.includes(g)).concat({ items: [...hit.flatMap(g => g.items), it], files: all, keys: new Set(all.map(key)) })
  }
  return groups
}

// Small groups are put together, so that one fixer reads the project once for several of them.
function pack(groups, most) {
  const bundles = []
  for (const g of [...groups].sort((a, b) => b.items.length - a.items.length)) {
    const b = bundles.find(x => x.items.length + g.items.length <= most)
    if (b) { b.items.push(...g.items); b.files.push(...g.files) } else bundles.push({ items: [...g.items], files: [...g.files] })
  }
  return bundles
}

// ---- answers
const S = { type: 'string' }
const LIST = { type: 'array', items: S }
const obj = (properties, optional = []) => ({ type: 'object', properties, required: Object.keys(properties).filter(k => !optional.includes(k)) })
const FINDING = obj({ severity: { type: 'string', enum: ['high', 'medium', 'low'] }, file: S, also_files: LIST, line: { type: 'integer' }, problem: S, evidence: S, fix: S }, ['also_files', 'line'])
const FINDINGS = { type: 'array', items: FINDING }
const CONTRACT = obj({ head: S, summary: S, files: LIST, pieces: { type: 'array', items: obj({
  id: S, title: S, files: LIST, work: S, critical: { type: 'boolean' }, size: { type: 'integer', enum: [1, 2, 3] }, needs: LIST }) } })
const BUILT = obj({ built: { type: 'boolean' }, summary: S, plan_differences: LIST, open_items: LIST, outside: FINDINGS })
const REVIEW = obj({ findings: FINDINGS, covered: S })
const VERDICTS = obj({ verdicts: { type: 'array', items: obj({ id: S, real: { type: 'boolean' }, reason: S, better_fix: S }, ['better_fix']) } })
const FIXED = obj({ results: { type: 'array', items: obj({ id: S, outcome: { type: 'string', enum: ['fixed', 'rejected', 'outside', 'not-done'] }, note: S }) },
  files: { type: 'array', items: obj({ file: S, before: S, after: S }) }, outside: FINDINGS })
const CHECKED = obj({ ran: { type: 'boolean' }, passed: { type: 'boolean' }, command: S, output: S, left_out: LIST, findings: FINDINGS })
const COMMITTED = obj({ committed: { type: 'boolean' }, branch: S, head: S, left: LIST, changed: LIST, note: S })

// ---- prompts
let from = A.base
const COMMON = () => `
Repo: ${A.repo || 'see its CLAUDE.md'}. The step's plan: ${A.plan}. The step's one folder: ${ROOT} (branch ${A.branch}).

Rules of this run:
- Many agents work in this folder at this moment. Change only the files that are named as yours. A file that is not yours may be half written: to know what it gives you, read its contract with git -C ${ROOT} show ${from}:<path>.
- Use git only to read (show, diff, grep, log, with git --no-optional-locks). Never add, commit, checkout, switch, stash, reset, restore, merge, clean or push. One other agent commits.
${RECORDS.length ? `- Nobody changes these files during the run: ${A.records.join(', ')}. They hold what the step as a whole adds up to, and another agent writes them. Report in "outside" what they must say about your change (the whole entry, with the id that your code cites), once.
` : ''}- Run no tests, type checks, builds, package managers or servers. The folder is incomplete until every piece is in, so a check would fail on other agents' work. The checks follow when all the work is in.
- Read what you need and no more: search first, read with an offset and a limit, cut long output.
${A.rules ? `\nRules of the project that bear on this step:\n${A.rules}\n` : ''}${A.notes ? `\nDecisions newer than the plan (they win where they differ):\n${A.notes}\n` : ''}`

const OUTSIDE = `outside: every change in a file that is not yours without which your own change is wrong or incomplete, as a finding (severity, file, also_files, problem, evidence, fix). No improvements, and nothing that is already so. Do not make it. This is also where you report a contract that is wrong; build your own part against the contract as it is written.`

const contractPrompt = () => `You prepare step ${A.id} so that many builders can work on it at the same moment.
${COMMON()}
In this job every file is yours and you do commit, once, at the end.

1. Read the plan once, and the code it changes.
2. Write the contract into the folder: everything that one part of the step takes from another, as real code. Each shared function, type, constant, format and message has its final file, its final exported name and its full signature, and a comment that states exactly what it does (inputs, outputs, errors, order, units), so that a builder can write code or a test against it without seeing its body. The body only throws an error "not built: <piece id>". Create every new file of the step, test files too, with its header or stub.
3. Make the small edits to shared files yourself, completely: export lists, registries, route tables, counts, manifests, configuration. A file that several parts of the step would touch is what makes builders wait for each other.
4. Cut the rest into pieces, one builder each. 16 builders can run at once: give all of them work from the first minute, but cut no piece so small that reading for it is more work than writing it.
   - Every file that is still to change belongs to exactly one piece.${RECORDS.length ? ' The files that nobody changes during the run (above) get no piece.' : ''} A piece is normally one file, or two or three that only make sense together. Cut by file, not by plan task: one plan task normally gives several pieces.
   - Where new work for several pieces would land in one large file, put it in new files, unless the plan says otherwise.
   - Tests are pieces of their own. They are written from the contract at the same time as the code. An older test that the step makes wrong belongs to a piece too.
   - needs is empty. Name another piece there only when its finished body, and not its contract, is required to write this one.
   - work tells the builder everything: the section of the plan, the names, the behaviour, the edge cases, what its tests must assert, and which contract files to read. The builder reads that and not the whole plan.
   - critical is true for money, data safety, anything that deletes or migrates data, and protocol or file formats, and for what the project's CLAUDE.md names as critical.
   - size is 1 (small), 2 or 3 (large). The large ones start first.
5. Check the cut: every bullet of the plan is in the contract or in one piece, and no file is in two pieces.
6. git symbolic-ref --short HEAD must print ${A.branch}. Commit everything with git add -A and git commit -m "step ${A.id}: contract", with no trailer. Do not push.
Return head (git rev-parse HEAD), summary (what the contract holds, at most 150 words), files (the files you changed or created) and pieces.`

const contractCheckPrompt = C => `You check the contract of step ${A.id} while the builders already work from it.
${COMMON()}
You change nothing. Read the plan, then the contract: git -C ${ROOT} show ${C.head} and git -C ${ROOT} show ${C.head}:<path>. Do not read the folder's working files, which change as you read.
The pieces: ${C.pieces.map(p => `\n- ${p.id} [${p.files.join(', ')}]: ${p.title}`).join('')}
Look for: a bullet of the plan that is in no piece and not in the contract; a signature, type, format or stated behaviour that is wrong or that two builders would read differently; a caller in the existing code that the contract breaks and no piece corrects; an older test that will pin the old behaviour and is in no piece.
Report at most 12 findings, the most important first, with evidence. An empty list is a good answer. Return findings and covered.`

const buildPrompt = (p, C) => `You are the builder of one piece of step ${A.id}: ${p.id}, "${p.title}".${p.critical ? ' It is on a CRITICAL path (money, data safety or formats). Be exact.' : ''}
${COMMON()}
Your files, and yours alone: ${p.files.join(', ')}
Your work: ${p.work}
The contract (commit ${C.head}): ${C.summary}
${p.needs.length ? `These pieces are built, and you may read their files in the folder: ${p.needs.join(', ')}.\n` : ''}
1. Run git --no-optional-locks -C ${ROOT} diff ${C.head} -- <your files>. If it shows changes, an earlier builder of this piece stopped: keep what is right and go on from it.
2. Read the contract of what you use, and the section of the plan that your work names.
3. Write your files completely. Keep every name, signature and stated behaviour of the contract. Leave no "not built" stub in them.
4. No check runs now, so check by reading: each import path and exported name, each signature and type against the contract, and in a test each expected value against the stated behaviour.
5. Every limit, default, format or word that a user, agent or operator meets comes from the plan or a source it names. Invent none.
6. Read your diff once more against your work, point by point.
Return built (true only when all of it is written), summary (at most 60 words), plan_differences, open_items (what the test phase or a person must know) and ${OUTSIDE}`

const reviewPrompt = (p, r, C) => `You review one piece of step ${A.id}: ${p.id}, "${p.title}".${p.critical ? ' It is on a CRITICAL path (money, data safety or formats).' : ''}
${COMMON()}
You change nothing. The piece's files are finished and stand still: ${p.files.join(', ')}. Read git --no-optional-locks -C ${ROOT} diff ${C.head} -- <those files>, and the whole files where you need them.
Its work was: ${p.work}
The builder says: ${r.summary}${r.plan_differences.length ? ` Differences from the plan: ${JSON.stringify(r.plan_differences)}` : ''}
Look for: a point of the work that is missing or different; wrong logic, a missed case, a wrong name, import or signature against the contract; a test that asserts something other than the stated behaviour, or that cannot fail; a user-facing limit, default or word with no source.
Report at most 8 findings, the most important first, each with the file, the line, the problem, the evidence (quote it) and the fix; put in also_files every other file the fix must change. No style preferences, and nothing you did not check in the code. An empty list is a good answer. Return findings and covered.`

const LENSES = [
  ['code', 'Read the cited lines, their callers and the tests. Is the problem there exactly as the finding says?'],
  ['plan', 'Read the plan and the notes above. Does the plan or a recorded decision require what the finding asks? A finding that asks for something the plan rejected is not real.'],
  ['effects', 'Take the proposed fix as applied. Would it break a caller, a test, recorded data or a project rule? When the problem is real and the fix is wrong, answer real true and give a better fix.'],
]
const show = f => `- id ${f.id} [${f.severity}] ${filesOf(f).join(', ')}${f.line ? ` line ${f.line}` : ''}\n  problem: ${f.problem}\n  evidence: ${f.evidence}\n  proposed fix: ${f.fix}`
const checkPrompt = (items, g, lens) => `You check review findings on ${g.what} of step ${A.id}.
${COMMON()}
You change nothing. These files stand still while you read them in the folder: ${g.files.join(', ')}. Open the code for every finding, at least one search or read each.
Your lens: ${lens[1]}
Be sceptical: a finding is real only when the code or the plan shows it.
${items.map(show).join('\n')}
Return one verdict for every id: real, reason (at most 50 words, with what you read), and better_fix only when the proposed fix is wrong.`

const fixPrompt = (items, g) => `You fix findings on ${g.what} of step ${A.id}.${g.critical ? ' It is on a CRITICAL path (money, data safety or formats). Be exact.' : ''}
${COMMON()}
Your files, and yours alone: ${g.files.join(', ')}
1. Before you change a file, run git -C ${ROOT} hash-object -w <file> and note the id it prints (before). Run it again when you are done with the file (after). This is the one git command that writes which you may use; the reviewer reads your change from the two ids. For a file that did not exist, before is "none".
2. For each finding, first check it yourself and find the root cause. If it is wrong, change nothing and say why (rejected). If it is right, fix it in the place that owns the fault, not at the symptom (fixed). If that place is in a file that is not yours, report it (outside).
3. Keep every other behaviour as it is. Check by reading, because no test runs now.${g.records ? `
4. These are the record files of the whole step, and nobody else writes them. Read all the requests before you write: several can name the same entry, number or count, so settle them together, give each decision one number, and state counts as they are when you have finished. Check each statement against the code as it stands now, not against the request. A file that a command generates is not written by hand: answer rejected with the note "generated".` : ''}
${items.map(f => `${show(f)}${f.votes === undefined ? '' : `\n  checkers: ${f.judged ? '' : 'too few answered, so check this one with extra care. '}${f.notes.join(' | ')}`}`).join('\n')}
Return for every id its outcome (fixed, rejected, outside or not-done) and a note of at most 40 words; files (each file you changed, with before and after); and ${OUTSIDE}`

const reReviewPrompt = (fx, items, g) => `You review a fix on ${g.what} of step ${A.id}: only the fix.
${COMMON()}
You change nothing. What the fixer changed:
${fx.files.map(x => `- ${path(x.file)}: ${x.before === 'none' ? `new file, git -C ${ROOT} show ${x.after}` : `git -C ${ROOT} diff ${x.before} ${x.after}`}`).join('\n') || '- nothing: it rejected every finding or passed it on'}
The findings, and what the fixer says of each:
${items.map(f => { const r = fx.results.find(x => x.id === f.id); return `- ${f.id} ${path(f.file)}: ${f.problem}\n  fixer: ${r ? `${r.outcome}, ${r.note}` : 'no answer'}` }).join('\n')}
${fx.outside.length ? `The fixer passed these on to the files' next fixer. They are known, so do not report them again:${fx.outside.map(f => `\n- ${path(f.file)}: ${f.problem.slice(0, 160)}`).join('')}\n` : ''}Report only: a finding that is not fixed although the fixer says so; a rejection that is wrong; a new fault that the fix adds. At most 6 findings, with evidence; an empty list is a good answer. Return findings and covered.`

const seamPrompt = (area, C, known) => `You review one side of step ${A.id} as a whole, after its pieces were built by separate builders at the same time.
${COMMON()}
You change nothing. Every file stands still now. Read git --no-optional-locks -C ${ROOT} diff ${A.base} -- <path>, and whole files where you need them.
Your side: ${area.look}
Each piece had its own review, so report only what shows when the pieces are read together. Known already: ${known.length ? known.map(k => `\n- ${k}`).join('') : 'nothing'}
Report at most 12 findings, the most important first, each with file, line, problem, evidence and fix; put in also_files every other file the fix must change. An empty list is a good answer. Return findings and covered.`

const commitPrompt = what => `Commit the work in ${ROOT}. Change no file. No other agent writes in the folder now.
1. git -C ${ROOT} symbolic-ref --short HEAD must print ${A.branch}. If it does not, stop and report it (committed false).
2. git -C ${ROOT} add -A, then git -C ${ROOT} commit -m "step ${A.id}: ${what}", with no trailer. "Nothing to commit" is fine. Do not push.
3. Return committed, branch, head (git -C ${ROOT} rev-parse HEAD), left (each line of git -C ${ROOT} status --porcelain --untracked-files=all), changed (each line of git -C ${ROOT} diff --name-only ${from} HEAD) and note (anything that did not go as written here, or an empty text).`

const testPrompt = (n, prev) => `You run the check of step ${A.id} on the finished work, run ${n} of at most ${CHECKS}. No other agent writes in the folder now.
Repo: ${A.repo || 'see its CLAUDE.md'}. Folder: ${ROOT} (branch ${A.branch}, commit ${head}). What this run changed: git -C ${ROOT} diff --name-only ${A.base} ${head}.
${A.rules ? `\nRules of the project that bear on this step:\n${A.rules}\n` : ''}
The check, and how to choose what it covers:
${A.check}

1. You change no file, and you run nothing but this check and what reads its output. Where the check takes test files, name every test file that this run changed and every test file that covers a file it changed (search the tests for the changed modules' names).${prev ? ` This is a later run, so name only the test files that failed in the run before, and those that cover what was changed since then: git -C ${ROOT} diff --name-only ${prev.head} ${head}. What passed before and was not touched is not run again. The run before ended with:\n${prev.output.slice(-1500)}\n` : ''}
   Leave out a test that measures time or load, or that is known to run for minutes (search the chosen files for long durations and waits): the whole suite runs it after this. Name each in left_out with the reason. The one exception is such a test that the run itself changed.
2. Give each run a name or log of its own when the command takes one, so that you never read the output of an older run. Start it once, in the foreground, with the longest timeout the tool allows. If it goes to the background all the same, wait for that same run with one foreground command that ends when its output shows the end, and repeat that as often as it takes. A command in the background is stopped when you give your answer, so never answer while the check still runs, and never start a second one beside it.
3. ran is true only when the check itself ran to its end on this commit. A machine that did not answer, a lost connection or a command that did not start is ran false; try that once more first. passed is true only when every part of it passed. A failure that the text of the check above expects and calls no finding does not count against that: name each one in left_out, with the words of the text that expect it. output holds the last lines as they were printed, with the totals and exit codes.
4. For the failures, return findings. Read the failing code and test far enough to name the file that owns the fault: one finding for each cause, not for each failing line, with the other files that must change in also_files. evidence quotes the failure as it was printed, because the fixer cannot run the check. When a test is wrong because the behaviour changed on purpose, the test file owns the fault. Never propose to weaken or skip a test, or to silence the type check. severity is high when something does not build or run, otherwise medium. No failure is left out: when there are very many, put those of one file in one finding.
Return ran, passed, command (as you ran it), output, left_out and findings.`

// ---- findings: checked, fixed and reviewed again, inside one group of files that nobody else changes
async function judge(items, g, round) {
  const vote = async (list, lenses) => {
    if (!list.length) return []
    const answers = (await parallel(lenses.map(l => () => ask(checkPrompt(list, g, l), { ...HIGH, label: `check ${g.tag} r${round} ${l[0]}`, phase: 'Check', schema: VERDICTS })))).filter(Boolean)
    return list.map(f => {
      const vs = answers.map(a => a.verdicts.find(v => v.id === f.id)).filter(Boolean)
      const real = vs.filter(v => v.real).length
      const judged = vs.length >= Math.min(2, lenses.length)
      // A finding that too few checkers answered is never counted as refuted: it goes to the fixer, marked.
      return { ...f, votes: vs.length, judged, confirmed: !judged || real * 2 >= vs.length, notes: vs.map(v => `${v.real ? 'real' : 'not real'}: ${v.reason}${v.better_fix ? ` Better fix: ${v.better_fix}` : ''}`) }
    })
  }
  const sure = items.filter(f => f.sure).map(f => ({ ...f, confirmed: true }))
  const hard = items.filter(f => !f.sure && (g.critical || f.severity !== 'low'))
  const easy = items.filter(f => !f.sure && !hard.includes(f))
  return (await parallel([() => vote(hard, LENSES), () => vote(easy, [['one', `${LENSES[0][1]} ${LENSES[1][1]}`]])])).flat().filter(Boolean).concat(sure)
}

async function settle(g) {
  const out = { open: [], done: [], dropped: [], outside: [], unreviewed: [] }
  const mine = new Set(g.files.map(key))
  let incoming = g.findings
  // serial: each round answers what the review of the round before it found, in the same files
  for (let round = 1; incoming.length; round++) {
    if (!g.records) incoming = withoutRecords(incoming)
    out.outside.push(...withoutTests(incoming.filter(f => !filesOf(f).every(x => mine.has(key(x))))))
    const here = incoming.filter(f => filesOf(f).every(x => mine.has(key(x)))).map((f, i) => ({ ...f, id: `${g.tag}.${round}.${i + 1}` }))
    if (!here.length) break
    const judged = await judge(here, g, round)
    out.dropped.push(...judged.filter(f => !f.confirmed))
    const todo = judged.filter(f => f.confirmed)
    if (!todo.length) break
    if (round > ROUNDS) { out.open.push(...todo); break }
    const fx = await ask(fixPrompt(todo, g), { ...HIGH, label: `fix ${g.tag} r${round}`, phase: 'Fix', schema: FIXED })
    if (!fx) { out.open.push(...todo); break }
    for (const f of todo) {
      const r = fx.results.find(x => x.id === f.id) || { outcome: 'not-done', note: 'the fixer gave no answer' }
      out.done.push({ id: f.id, severity: f.severity, file: path(f.file), problem: f.problem, outcome: r.outcome, note: r.note })
      if (r.outcome === 'not-done' || (r.outcome === 'outside' && !fx.outside.length)) out.open.push(f)
    }
    // A change that a builder or fixer requires is work, not a suspicion: its next fixer checks it and a reviewer reads the result, so no checkers vote on it.
    out.outside.push(...fx.outside.map(f => ({ ...f, sure: true })))
    fx.files.filter(x => x.before === 'none').forEach(x => owned.add(key(x.file)))
    const rr = await ask(reReviewPrompt(fx, todo, g), { ...HIGH, label: `review fix ${g.tag} r${round}`, phase: 'Review', schema: REVIEW })
    if (!rr) { out.unreviewed.push(`the fix ${g.tag} round ${round}`); break }
    incoming = rr.findings
  }
  return out
}

// ---- the run
const open = [], done = [], dropped = [], unreviewed = [], strays = [], left = []
const owned = new Set()
const criticalFiles = new Set()
let head = A.base, committed = true, contract = null, pieces = [], results = [], incoming = []
const take = s => { open.push(...s.open); done.push(...s.done); dropped.push(...s.dropped); unreviewed.push(...s.unreviewed) }
const commit = async (what, label) => {
  const c = await ask(commitPrompt(what), { ...LIGHT, label, phase: 'Commit', schema: COMMITTED })
  committed = Boolean(c && c.committed && c.branch === A.branch)
  if (!committed) { log(`step ${A.id}: ${label} did not succeed${c ? `: ${c.note}` : ''}`); return }
  head = c.head
  left.splice(0, left.length, ...c.left)
  strays.splice(0, strays.length, ...c.changed.filter(f => f && !owned.has(key(f))))
}

if (A.findings) {
  incoming = A.findings.map(f => ({ ...f, sure: true }))
  for (const f of A.findings) if (f.critical) filesOf(f).forEach(x => criticalFiles.add(key(x)))
} else {
  phase('Contract')
  contract = await ask(contractPrompt(), { ...HIGH, label: `contract ${A.id}`, phase: 'Contract', schema: CONTRACT })
  if (!contract || !contract.pieces.length) return { step: A.id, clean: false, stopped_on: contract ? 'the contract agent returned no pieces' : 'the contract agent gave no answer', head: A.base, folder: ROOT, branch: A.branch }
  from = head = contract.head

  // Two pieces that name the same file become one piece, so that no file has two builders whatever the cut says.
  const alias = {}
  pieces = groupByFiles(contract.pieces, p => p.files.map(path)).map(g => {
    const id = g.items.map(p => p.id).join('+')
    g.items.forEach(p => { alias[p.id] = id })
    if (g.items.length > 1) log(`step ${A.id}: pieces ${g.items.map(p => p.id).join(', ')} name the same file and get one builder`)
    return { id, title: g.items.map(p => p.title).join('; '), files: g.files, work: g.items.map(p => p.work).join('\n\n'), critical: Boolean(A.critical) || g.items.some(p => p.critical),
      size: Math.min(3, g.items.reduce((n, p) => n + p.size, 0)), needs: g.items.flatMap(p => p.needs) }
  })
  for (const p of pieces) {
    const rec = p.files.filter(isRecord)
    if (rec.length) ledger.push({ severity: 'medium', file: rec[0], also_files: rec.slice(1), problem: p.title, evidence: A.plan, fix: p.work, sure: true })
    p.files = p.files.filter(f => !isRecord(f))
  }
  pieces = pieces.filter(p => p.files.length)
  const byId = Object.fromEntries(pieces.map(p => [p.id, p]))
  for (const p of pieces) p.needs = [...new Set(p.needs.map(n => alias[n]))].filter(n => byId[n] && n !== p.id)
  // A circle of needs would never start: the contract stands in for the piece that closes it.
  const seen = {}
  const visit = p => {
    seen[p.id] = 'open'
    p.needs = p.needs.filter(n => {
      if (seen[n] === 'open') { log(`step ${A.id}: ${p.id} and ${n} need each other; ${p.id} starts from the contract`); return false }
      if (!seen[n]) visit(byId[n])
      return true
    })
    seen[p.id] = 'closed'
  }
  pieces.forEach(p => { if (!seen[p.id]) visit(p) })
  pieces.sort((a, b) => b.size - a.size)
  for (const p of pieces) for (const f of p.files) { owned.add(key(f)); if (p.critical) criticalFiles.add(key(f)) }
  log(`step ${A.id}: ${pieces.length} pieces, ${pieces.filter(p => !p.needs.length).length} of them start at once`)

  phase('Build')
  const started = {}
  const build = p => started[p.id] ??= Promise.all(p.needs.map(n => build(byId[n]))).then(async prev => {
    if (!prev.every(r => r && r.built)) return null
    const opts = { ...(p.critical ? HIGH : MEDIUM), label: `build ${p.id}`, phase: 'Build', schema: BUILT }
    const r = await ask(buildPrompt(p, contract), opts)
    return r && !r.built ? (await once(buildPrompt(p, contract), { ...opts, ...HIGH, label: `build ${p.id} second` })) || r : r
  })
  const builders = parallel(pieces.map(p => async () => {
    const b = await build(p)
    if (!b || !b.built) return { piece: p, built: false, build: b, outside: b ? b.outside : [] }
    const rev = await ask(reviewPrompt(p, b, contract), { ...HIGH, label: `review ${p.id}`, phase: 'Review', schema: REVIEW })
    if (!rev) unreviewed.push(`piece ${p.id}`)
    const s = await settle({ tag: p.id, what: `piece ${p.id}`, files: p.files, critical: p.critical, findings: rev ? rev.findings : [] })
    take(s)
    return { piece: p, built: true, build: b, outside: [...b.outside.map(f => ({ ...f, sure: true })), ...s.outside] }
  }))
  const contractCheck = ask(contractCheckPrompt(contract), { ...HIGH, label: `check contract ${A.id}`, phase: 'Review', schema: REVIEW })
  // A barrier: the joins between pieces can be read only when every piece is in.
  const [ran, cc] = [await builders, await contractCheck]
  results = ran.map((r, i) => r || { piece: pieces[i], built: false, build: null, outside: [] })
  if (!cc) unreviewed.push('the contract')
  incoming = [...(cc ? cc.findings : []), ...results.flatMap(r => r.outside)]

  if (results.some(r => !r.built)) {
    log(`step ${A.id}: not built: ${results.filter(r => !r.built).map(r => r.piece.id).join(', ')}. The joins are not reviewed until every piece is in`)
    open.push(...incoming)
    unreviewed.push('the joins between the pieces')
    incoming = []
  } else {
    phase('Review')
    const chunks = Array.from({ length: Math.ceil(pieces.length / 8) }, (_, i) => pieces.slice(i * 8, i * 8 + 8))
    const list = c => c.map(p => `${p.id} [${p.files.join(', ')}]`).join('; ')
    const areas = [
      ...chunks.map((c, i) => ({ tag: `joins ${i + 1}`, look: `the joins around these pieces: ${list(c)}. For everything they export and everything they use from another piece: do both sides agree on the name, signature, types, units, order, errors and empty cases? Does any "not built" stub remain? Does code outside the step that calls them still hold?` })),
      ...chunks.map((c, i) => ({ tag: `plan ${i + 1}`, look: `the plan, bullet by bullet, for what these pieces deliver: ${list(c)}. Is each bullet built, and does each user, agent or operator get it on every way in that the plan names?` })),
      { tag: 'tests', look: 'the tests. Does each new test match the code as it was written, and would it fail if the behaviour were wrong? For each behaviour that the step changes in existing code, search the older tests for the names, words and values, and report every one that would now fail.' },
      { tag: 'rules', look: `the project's rules (its CLAUDE.md and the rules above): a user-facing limit, default or word with no source, a document that says something the code does not do, a list, count or census that a new thing must be added to.` },
      ...(criticalFiles.size ? [{ tag: 'critical', look: `money, data safety and formats, across: ${[...criticalFiles].join(', ')}. Follow each amount, each deletion and each recorded or sent format from end to end through the pieces.` }] : []),
    ]
    const known = [...incoming, ...done].map(f => `${path(f.file)}: ${f.problem.slice(0, 120)}`)
    const seams = await parallel(areas.map(a => () => ask(seamPrompt(a, contract, known), { ...HIGH, label: `review ${a.tag}`, phase: 'Review', schema: REVIEW })))
    areas.forEach((a, i) => { const r = seams[i]; if (r) incoming.push(...r.findings); else unreviewed.push(`the side "${a.tag}"`) })
  }
}

const complete = !results.some(r => !r.built)
const critical = g => Boolean(A.critical) || g.files.some(f => criticalFiles.has(key(f)))
const settleAll = async (groups, tag, what) => {
  groups.forEach(g => g.files.forEach(f => owned.add(key(f))))
  const settled = await parallel(groups.map((g, i) => () => settle({ tag: `${tag}.${i + 1}`, what, files: g.files, findings: g.items, critical: critical(g) })))
  const outside = []
  settled.forEach((s, i) => { if (s) { take(s); outside.push(...s.outside) } else open.push(...groups[i].items) })
  return withoutTests(withoutRecords(outside))
}

// The record files have one writer at a time. It works beside the fixers of the code, which never touch those files.
let writer = null, batches = 0
const writeRecords = () => {
  if (writer || !ledger.length) return
  const batch = ledger.splice(0)
  const files = [...new Map(batch.flatMap(filesOf).map(f => [key(f), f])).values()]
  files.forEach(f => owned.add(key(f)))
  log(`step ${A.id}: ${batch.length} requests for ${files.length} record files, written beside the other work`)
  writer = settle({ tag: `records${++batches}`, what: 'the record files', files, findings: batch, critical: false, records: true })
    .then(s => { take(s); open.push(...s.outside) }, () => { open.push(...batch) }).then(() => { writer = null })
}

let round = 0, testRound = 0, last = ROUNDS
const fixCode = async () => {
  // serial: a later round holds only what the fixes of the round before it asked for in files outside their own group
  while (incoming.length && round < last) {
    round++
    const fresh = [...new Map(incoming.map(f => [`${key(f.file)}:${f.line || f.problem}`, f])).values()]
    const groups = groupByFiles(fresh, filesOf)
    for (const g of groups) if (g.files.length > 8) log(`step ${A.id}: one group holds ${g.files.length} files (${g.files.slice(0, 3).join(', ')} and more), so one fixer after another works on it and the run lasts as long as it does`)
    log(`step ${A.id}: round ${round}, ${fresh.length} findings in ${groups.length} groups of files at once`)
    incoming = await settleAll(groups, `j${round}`, 'the joined step')
    writeRecords()
  }
}
const fixTests = async () => {
  if (!testWork.length) return
  const work = testWork.splice(0)
  const groups = pack(groupByFiles(work, filesOf), 6)
  log(`step ${A.id}: ${work.length} changes in tests, by ${groups.length} fixers at once`)
  incoming.push(...await settleAll(groups, `t${++testRound}`, 'the tests of the step'))
}
const fixAll = async () => {
  phase('Fix')
  last = round + ROUNDS
  incoming = withoutTests(withoutRecords(incoming))
  writeRecords()
  await fixCode()
  await fixTests()
  // What the work on the tests found in the code, and what that asks of the tests, once more.
  await fixCode()
  await fixTests()
  // serial: one writer at a time in the record files
  while (writer || ledger.length) { writeRecords(); await writer }
}
if (complete) await fixAll()
const rest = () => open.push(...incoming.splice(0), ...testWork.splice(0), ...ledger.splice(0))
rest()
await commit(complete ? (A.findings ? 'fixes' : 'pieces and fixes') : 'pieces, incomplete', `commit ${A.id}`)

// The check runs on a commit, so what passed is exactly what `head` names.
const checks = []
let checked = A.check ? 'not run' : 'not asked for'
// serial: each run of the check answers for the fixes of the run before it
for (let n = 1; A.check && complete && committed; n++) {
  phase('Test')
  const t = await ask(testPrompt(n, checks[checks.length - 1]), { ...MEDIUM, label: `test ${A.id} ${n}`, phase: 'Test', schema: CHECKED })
  if (!t || !t.ran) { checked = 'not run'; log(`step ${A.id}: the check did not run${t ? `: ${t.output.slice(-300)}` : ''}`); break }
  checks.push({ head, passed: t.passed, command: t.command, output: t.output, left_out: t.left_out, failures: t.findings.length })
  checked = t.passed && !t.findings.length ? 'passed' : 'failed'
  log(`step ${A.id}: check ${n} ${checked}${t.findings.length ? `, ${t.findings.length} causes` : ''}`)
  if (checked === 'passed') break
  if (n === CHECKS || !t.findings.length) { open.push(...t.findings); break }
  incoming = t.findings.map(f => ({ ...f, sure: true }))
  await fixAll()
  rest()
  await commit(`fixes after check ${n}`, `commit ${A.id} ${n}`)
}

const notBuilt = results.filter(r => !r.built).map(r => r.piece.id)
const brief = f => ({ severity: f.severity, file: path(f.file), also_files: f.also_files || [], line: f.line, problem: f.problem, evidence: f.evidence, fix: f.fix })
return {
  step: A.id,
  // Without a check, clean says nothing about tests: none ran in this run.
  clean: committed && (!A.check || checked === 'passed') && !notBuilt.length && !open.length && !unreviewed.length && !strays.length && !left.length,
  folder: ROOT, branch: A.branch, contract: contract && contract.head, head, committed, checked, checks,
  not_built: notBuilt, still_open: open.map(brief), not_reviewed: unreviewed, files_changed_without_owner: strays, files_not_committed: left,
  pieces: results.map(r => ({ id: r.piece.id, files: r.piece.files, critical: r.piece.critical, built: r.built, summary: r.build ? r.build.summary : '',
    plan_differences: r.build ? r.build.plan_differences : [], open_items: r.build ? r.build.open_items : [] })),
  fixes: done, refuted: dropped.map(f => ({ file: path(f.file), problem: f.problem, votes: f.votes, notes: f.notes })),
}
