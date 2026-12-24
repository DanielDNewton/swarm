export const meta = {
  name: 'swarm-build',
  description: 'Build one plan step with as many builders at once as it allows: the shared interfaces are written first, every file then has one builder, each piece is reviewed and corrected as soon as it is built, and every fault that is left goes to the owners of its files at once',
  phases: [
    { title: 'Contract', detail: 'one agent writes the names, types and stubs the pieces share, and cuts the step into pieces' },
    { title: 'Build', detail: 'one builder per piece, all at once, in one folder; no file has two builders' },
    { title: 'Review', detail: 'each piece as soon as it is built, then the joins between pieces, split by area' },
    { title: 'Join', detail: 'one agent puts the findings together that are the same fault' },
    { title: 'Check', detail: 'three checkers for a finding on money, data safety or formats, none for the rest' },
    { title: 'Fix', detail: 'every fault goes to the owners of its files, all owners at once' },
    { title: 'Commit', detail: 'one agent commits; no builder touches git' },
    { title: 'Test', detail: 'the check command, beside the review of the joins, after a failure beside a later round, and on the finished work' },
  ],
}
// swarm: the contract agent cuts the step by file, so a piece waits for another only where the contract cannot stand in for it

// The swarm build (skill: swarm). The arguments:
//   id           short name of the step, used in labels
//   plan         path of the plan. Not needed with `findings`
//   folder       the one work tree of this build, already made, clean, on `branch`
//   branch       its branch
//   base         the commit the folder stands at when the run starts
//   model        model of every builder, reviewer, checker and fixer
//   light_model  model of the commit agent
//   repo, rules, notes   optional text for every agent: what the repo is, its rules, decisions newer than the plan
//   rule_files   optional: files with the rules of the project. With them, agents can start without the full text of every rules
//                file, memory and tool list (see TYPES): those that write or judge code read these files first
//   decisions    optional: a file into which decisions go that come while the run works. They win over the plan. The agent that
//                joins the findings reads it and gives each one to the owners of its files. The run looks at it once more at its
//                end: a decision that came too late stands in still_open
//   records      optional: files, and folders that end in "/", that hold registers, counts, change logs and documents of
//                the whole step. Nearly every change asks for a line there, so no builder writes them: the requests are gathered,
//                and one writer at a time puts them in, beside the work on the code
//   generated    optional: files and folders that a command writes. Nobody changes them by hand
//   generate     that command, when `generated` is given. It runs before the commit of the finished work
//   tests        optional: the test files and folders, in the same form
//   check        optional: the command that shows whether the finished work holds (type check, lint and the tests that cover the
//                change), and how to choose those tests. Write {folder} where the command takes the folder: it then runs in a work
//                tree of its own, first beside the review of the joins, after a failure again beside a later round, and then on
//                the finished work, at most CHECKS times. Without {folder} it runs only at the end. Not the place for a whole
//                suite. It has to print each result as soon as it has it and to give each test a time limit: one test that hung
//                once hid the results of seventeen others for a quarter of an hour
//   piece_check  optional: a command that checks the syntax or the types of a builder's own files alone, in seconds. Never tests:
//                all builders run it on this computer at the same moment, and a limit in words holds nobody, because they do not
//                know of each other. A run in which "at most 4" stood there had 21 test runs at once and jammed Windows for an hour
//   critical     optional: true puts the whole step on the critical-path rules; use it only when every file is on such a path
//   findings     optional: skip the build and fix these (for example the failures of the test phase); each is
//                { severity, file, also_files, problem, evidence, fix, critical }. They count as confirmed: no checkers look at them
// A run that stops, at a usage limit too, goes on with the same call and resumeFromRunId: finished agents answer from the record.
const A = typeof args === 'string' ? JSON.parse(args) : args
for (const k of ['id', 'folder', 'branch', 'base', 'model', 'light_model', ...(A && A.findings ? [] : ['plan'])]) if (!A || !A[k]) throw new Error(`swarm-build: the argument "${k}" is missing`)
// A path or a word that names tests, but not the words that rule them out.
if (/\btests?\b|\bspecs?\b|pytest|unittest|vitest|\bjest\b|\bmocha\b/i.test(String(A.piece_check || '').replace(/\b(no|not|never|without)( (a|any|the|run|runs|running))* tests?\b/gi, ''))) throw new Error('swarm-build: `piece_check` names tests. Every builder would run them on this computer at the same moment. It may only check the syntax or the types of single files. Give the tests in `check`, which one agent runs in one place')
if ((A.generated || []).length && !A.generate) throw new Error('swarm-build: `generated` is given without `generate`, so nobody would write those files')
const HIGH = { model: A.model, effort: 'high' }
const MEDIUM = { model: A.model, effort: 'medium' }
const LIGHT = { model: A.light_model, effort: 'low' }
const ROUNDS = 3 // rounds of joined fixes; what is left after them stays open
const MORE = 2 // rounds on top of them, only for what the record writers or a check beside the work still ask
const CHECKS = 3 // runs of the check on the finished work
const JOIN_FROM = 8 // from so many findings on, one agent looks for those that are the same fault

// ---- calls
// Agents of these types start with about 7,000 tokens in place of 55,000, but without the project's rules: so they are used only when
// `rule_files` names those. A session that does not know the types uses the usual one.
const TYPES = { reader: 'swarm:reader', writer: 'swarm:writer' }
let small = (A.rule_files || []).length > 0, misses = 0, stopped = ''
// Every agent has a shell, and the computer is somebody's. One agent once ended all Node programs on it, to stop a script of its own.
// And builders that each ran their own tests once jammed the Windows service that every program start needs, and the desktop with it.
const SHELL = `

This computer is somebody's workplace, and many agents share it at this moment. Beside a command that your task names, run no tests, builds, servers or package managers on it: not a single test, not in a copy of the folder, not in a loop. When reading does not settle a question, try one small thing, one program at a time, and leave nothing running.
To stop something that you started, end that one process by its number. Never end processes by their name (taskkill /IM, Stop-Process -Name, pkill, killall): the work of other agents and people runs on this computer, and such a command ends it too.`
const once = async (prompt, { as, ruled, ...opts }) => {
  if (stopped) return null
  const typed = small && as
  let answer = null
  try {
    answer = await agent(`${typed && ruled ? `First read the project's rules, once and in full: ${A.rule_files.join(', ')}.\n\n` : ''}${prompt}${SHELL}`, typed ? { ...opts, agentType: TYPES[as] } : opts)
  } catch (e) {
    if (typed && /agent type .*not found/i.test(String(e && e.message))) {
      if (small) log(`step ${A.id}: this session does not know the agent type ${TYPES[as]}, so the agents start with the full text`)
      small = false
      return once(prompt, opts)
    }
  }
  misses = answer ? 0 : misses + 1
  // One agent that fails is an accident. Six in a row, with no answer between them, are a usage limit: more agents would only fail too.
  if (misses >= 6 && !stopped) { stopped = 'six agents in a row gave no answer, as at a usage limit'; log(`step ${A.id}: ${stopped}. Nothing more is started`) }
  return answer
}
// An agent that gives no answer is replaced once.
const again = (prompt, opts) => once(`An earlier agent on this job stopped before it answered in full. If your files hold unfinished work, it is that agent's: go on from it.\n\n${prompt}`, { ...opts, label: `${opts.label} again` })
const ask = async (prompt, opts) => (await once(prompt, opts)) || again(prompt, opts)

// ---- files
// One file, one name: backslashes, C:/ and /c/, doubled slashes, ./ and the full path all come to the path inside the folder.
const plain = f => String(f).trim().replace(/\\/g, '/').replace(/^\/([a-z])\//i, '$1:/').replace(/\/(\.?\/)+/g, '/').replace(/^(\.\/)+/, '')
const ROOT = plain(A.folder).replace(/\/$/, '')
const path = f => { const p = plain(f); return p.toLowerCase().startsWith(ROOT.toLowerCase() + '/') ? p.slice(ROOT.length + 1) : p }
const key = f => path(f).toLowerCase()
const unique = files => [...new Map(files.map(f => [key(f), path(f)])).values()]
const filesOf = f => unique([f.file, ...(f.also_files || [])])
const within = list => { const keys = (list || []).map(key); return f => keys.some(r => r.endsWith('/') ? key(f).startsWith(r) : key(f) === r) }
const isRecord = within(A.records), isGenerated = within(A.generated), isTest = within(A.tests)

// The record files have a writer of their own. What a finding asks of them goes to the ledger, what it asks of generated files is
// done by their command, and what it asks of other files stays.
const ledger = []
const only = (f, keep) => filesOf(f).filter(x => !isGenerated(x) && keep(x))
const on = (f, files, more) => ({ ...f, file: files[0], also_files: files.slice(1), ...more })
const forRecords = list => list.flatMap(f => { const rec = only(f, isRecord); return rec.length && !only(f, x => !isRecord(x)).length ? [on(f, rec, { line: undefined, sure: true })] : [] })
// What a finding asks of both waits as `records` on its code part, until that is corrected: a refuted finding leaves no trace in the records.
const forCode = list => list.flatMap(f => { const rest = only(f, x => !isRecord(x)); return rest.length ? [on(f, rest, { records: [...new Set([...(f.records || []), ...only(f, isRecord)])] })] : [] })
const code = list => { ledger.push(...forRecords(list)); return forCode(list) }
const sure = list => list.map(f => ({ ...f, sure: true }))

// ---- faults and their owners
// A fault is one or several findings that one correction settles. It keeps all of them, so findings that were joined wrongly are not lost.
const WEIGHT = { high: 3, medium: 2, low: 1 }
const criticalFiles = new Set()
function fault(sources, { keep = sources[0], shared = '', without = [], whole = false } = {}) {
  const out = without.filter(w => w && w.reason && sources.some(s => filesOf(s).some(f => key(f) === key(w.file))))
  const all = unique([...filesOf(keep), ...sources.flatMap(filesOf)]), some = all.filter(f => !out.some(w => key(w.file) === key(f)))
  const files = some.length ? some : all
  return { sources, keep, shared, whole, without: some.length ? out : [], files, file: files[0],
    severity: sources.map(s => s.severity).sort((a, b) => WEIGHT[b] - WEIGHT[a])[0],
    sure: whole || sources.every(s => s.sure), critical: Boolean(A.critical) || sources.some(s => s.critical) || files.some(f => criticalFiles.has(key(f))) }
}

// Every file of these faults gets exactly one owner. Files that share faults come to one owner, but only up to a share of the work:
// faults that overlap in a chain are cut into several lists and never become one long one. Then small lists are put together.
function deal(faults) {
  const at = new Map()
  for (const it of faults) for (const f of it.files) { if (!at.has(key(f))) at.set(key(f), { files: [f], faults: new Set() }); at.get(key(f)).faults.add(it) }
  const most = Math.max(6, Math.ceil(faults.length / 10)), wide = Math.max(8, most)
  const put = (a, b) => { a.files.push(...b.files); b.faults.forEach(i => a.faults.add(i)); b.files.forEach(f => at.set(key(f), a)) }
  const fits = (a, b) => a !== b && new Set([...a.faults, ...b.faults]).size <= most && a.files.length + b.files.length <= wide
  // A fault that came back undone goes to one owner, however many files it has.
  for (const it of faults.filter(i => i.whole)) for (const f of it.files) { const [a, b] = [at.get(key(it.file)), at.get(key(f))]; if (a !== b) put(a, b) }
  const pairs = new Map()
  for (const it of faults) it.files.forEach((f, i) => it.files.slice(i + 1).forEach(h => { const k = [key(f), key(h)].sort().join('\n'); pairs.set(k, (pairs.get(k) || 0) + 1) }))
  for (const [k] of [...pairs].sort((a, b) => b[1] - a[1])) { const [a, b] = k.split('\n').map(f => at.get(f)); if (fits(a, b)) put(a, b) }
  const lists = []
  for (const g of [...new Set(at.values())].sort((a, b) => b.faults.size - a.faults.size)) { const b = lists.find(x => fits(x, g)); if (b) put(b, g); else lists.push(g) }
  return lists.map(g => ({ files: g.files, faults: [...g.faults] }))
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
const REVIEW = obj({ findings: FINDINGS, count: { type: 'integer' }, covered: S })
// A reviewer says how many findings it has. When its list is shorter, findings were lost on the way: it is asked again, and what
// arrived the first time is kept.
const review = async (prompt, opts, what) => {
  const call = { ...HIGH, as: 'reader', ruled: true, phase: 'Review', schema: REVIEW, ...opts }, whole = a => a && a.count <= a.findings.length
  const one = await ask(prompt, call)
  if (whole(one)) return one.findings
  const two = one && !stopped ? await once(prompt, { ...call, label: `${call.label} once more` }) : null
  if (!whole(two)) unreviewed.push(what)
  return [...(one ? one.findings : []), ...(two ? two.findings : [])]
}
const JOINED = obj({ faults: { type: 'array', items: obj({ ids: LIST, keep: S, shared: S, without: { type: 'array', items: obj({ file: S, reason: S }) }, question: S }, ['without', 'question']) }, decisions: FINDINGS }, ['decisions'])
const VERDICTS = obj({ verdicts: { type: 'array', items: obj({ id: S, real: { type: 'boolean' }, reason: S, better_fix: S }, ['better_fix']) } })
const FIXED = obj({ results: { type: 'array', items: obj({ id: S, outcome: { type: 'string', enum: ['fixed', 'nothing', 'elsewhere', 'rejected', 'not-done'] }, note: S }) },
  files: { type: 'array', items: obj({ file: S, before: S, after: S }) }, outside: { type: 'array', items: { ...FINDING, properties: { ...FINDING.properties, for: S } } } })
const CHECKED = obj({ ran: { type: 'boolean' }, passed: { type: 'boolean' }, command: S, output: S, left_out: LIST, findings: FINDINGS })
const COMMITTED = obj({ branch: S, head: S, left: LIST, changed: LIST, generated: { type: 'boolean' }, note: S })

// ---- prompts
let from = A.base, head = A.base
// In the joined rounds the corrections of the round before are in the folder and not committed yet. `latest` holds the last id of each such file.
const latest = new Map()
const COMMON = (joined, at = head) => `
Repo: ${A.repo || 'see its CLAUDE.md'}. ${A.plan ? `The step's plan: ${A.plan}.` : 'There is no plan: the findings say what to correct.'} The step's one folder: ${ROOT} (branch ${A.branch}).

Rules of this run:
- Many agents work in this folder at this moment. Change only the files that are named as yours. ${joined ? `Read files in the folder: it holds the corrections of earlier rounds, which are not committed yet. A file that somebody corrects at this moment can be half written: when something in it looks unfinished, compare it with git -C ${ROOT} show ${at}:<path>.` : `A file that is not yours may be half written: to know what it gives you, read it as it was committed last, with git -C ${ROOT} show ${at}:<path>.`}
- Use git only to read (show, diff, grep, log, with git --no-optional-locks). Never add, commit, checkout, switch, stash, reset, restore, merge, clean or push. One other agent commits.
${(A.records || []).length ? `- Nobody changes these files during the run: ${A.records.join(', ')}. They hold what the step as a whole adds up to, and another agent writes them. Report in "outside" what they must say about your change (the whole entry, with the id that your code cites), once.
` : ''}${(A.generated || []).length ? `- A command writes these files, so nobody changes them and nobody reports that they are out of date: ${A.generated.join(', ')}.
` : ''}- Run no tests, type checks, builds, package managers or servers in the folder. It is incomplete until every piece is in, so a check would fail on other agents' work.${A.piece_check ? ` The one exception is the check of your own files alone: ${A.piece_check}` : ''}
- Read what you need and no more: search first, read with an offset and a limit, cut long output.
${A.rules ? `\nRules of the project that bear on this step:\n${A.rules}\n` : ''}${A.notes ? `\nDecisions newer than the plan (they win where they differ):\n${A.notes}\n` : ''}${A.decisions ? `\nDecisions that came while this run works stand in ${A.decisions}, when that file exists. They win over the plan and over everything above.\n` : ''}`
const OWN_CHECK = A.piece_check ? 'Run the check of your own files (above) until it shows no error in them. An error in another file that yours do not cause goes into "outside". What that check cannot show, check by reading' : 'No check runs now, so check by reading'

const OUTSIDE = `outside: every change in a file that is not yours without which your own change is wrong or incomplete, as a finding (severity, file, also_files, problem, evidence, fix). No improvements, and nothing that is already so. Do not make it. This is also where you report a contract that is wrong; build your own part against the contract as it is written.`

const contractPrompt = () => `You prepare step ${A.id} so that many builders can work on it at the same moment.
${COMMON()}
In this job every file is yours and you do commit, once, at the end.

1. Read the plan once, and the code it changes.
2. Write the contract into the folder: everything that one part of the step takes from another, as real code. Each shared function, type, constant, format and message has its final file, its final exported name and its full signature, and a comment that states exactly what it does (inputs, outputs, errors, order, units), so that a builder can write code or a test against it without seeing its body. The body only throws an error "not built: <piece id>". Create every new file of the step, test files too, with its header or stub.
3. Make the small edits to shared files yourself, completely: export lists, registries, route tables, counts, manifests, configuration${(A.records || []).length ? ' (not in the record files that nobody changes, above)' : ''}. A file that several parts of the step would touch is what makes builders wait for each other.
4. Cut the rest into pieces, one builder each. Up to about 20 builders can run at once: give all of them work from the first minute, but cut no piece so small that reading for it is more work than writing it.
   - Every file that is still to change belongs to exactly one piece.${(A.records || []).length ? ' What the plan and your own edits require in the record files (above) goes into one piece that names those files, with the full entries in work: it gets no builder, and the writer of the records puts them in.' : ''}${(A.generated || []).length ? ' Generated files get no piece.' : ''} A piece is normally one file, or two or three that only make sense together. Cut by file, not by plan task: one plan task normally gives several pieces.
   - Where new work for several pieces would land in one large file, put it in new files, unless the plan says otherwise.
   - No piece holds up the others: the joins are read only when the last piece is in. A new file that would get longer than about 700 lines becomes two or more files, each a piece of its own, unless the plan names it as one file or it has to be one file to run.
   - Tests are pieces of their own. They are written from the contract at the same time as the code. An older test that the step makes wrong belongs to a piece too.${A.check ? ` This check will run them: ${A.check.split('{folder}').join('<a work tree of the step>')}\n     Read how it runs a test (the machine, the user, the programs that are there, the time limits), and tell the writers of the tests in work what they must know of it, so that no test refuses to run there or waits for something that never comes.` : ''}
   - needs is empty. Name another piece there only when its finished body, and not its contract, is required to write this one.
   - work tells the builder everything: the section of the plan, the names, the behaviour, the edge cases, what its tests must assert, and which contract files to read. The builder reads that and not the whole plan.
   - critical is true for money, data safety, anything that deletes or migrates data, and protocol or file formats, and for what the project's rules name as critical.
   - size is 1 (small), 2 or 3 (large). The large ones start first.
5. Check the cut: every bullet of the plan is in the contract or in one piece, and no file is in two pieces.
6. git symbolic-ref --short HEAD must print ${A.branch}. Commit everything with git add -A and git commit -m "step ${A.id}: contract", with no trailer. Do not push.
Return head (git rev-parse HEAD), summary (what the contract holds, at most 150 words), files (the files you changed or created) and pieces.`

const contractCheckPrompt = C => `You check the contract of step ${A.id} while the builders already work from it.
${COMMON()}
You change nothing. Read the plan, then the contract: git -C ${ROOT} show ${C.head} and git -C ${ROOT} show ${C.head}:<path>. Do not read the folder's working files, which change as you read.
The pieces: ${C.pieces.map(p => `\n- ${p.id} [${p.files.join(', ')}]: ${p.title}`).join('')}
Look for: a bullet of the plan that is in no piece and not in the contract; a signature, type, format or stated behaviour that is wrong or that two builders would read differently; a caller in the existing code that the contract breaks and no piece corrects; an older test that will pin the old behaviour and is in no piece.
Report at most 12 findings, the most important first, with evidence. An empty list is a good answer. Return findings, count (how many findings the list holds) and covered.`

const buildPrompt = (p, C) => `You are the builder of one piece of step ${A.id}: ${p.id}, "${p.title}".${p.critical ? ' It is on a CRITICAL path (money, data safety or formats). Be exact.' : ''}
${COMMON()}
Your files, and yours alone: ${p.files.join(', ')}
Your work: ${p.work}
The contract (commit ${C.head}): ${C.summary}
${p.needs.length ? `These pieces are built, and you may read their files in the folder: ${p.needs.join(', ')}.\n` : ''}
1. Run git --no-optional-locks -C ${ROOT} diff ${C.head} -- <your files>. If it shows changes, an earlier builder of this piece stopped: keep what is right and go on from it.
2. Read the contract of what you use, and the section of the plan that your work names.
3. Write your files completely. Keep every name, signature and stated behaviour of the contract. Leave no "not built" stub in them.
4. ${OWN_CHECK}: each import path and exported name, each signature and type against the contract, and in a test each expected value against the stated behaviour.
5. Every limit, default, format or word that a user, agent or operator meets comes from the plan or a source it names. Invent none.
6. Read your diff once more against your work, point by point.
Return built (true only when all of it is written), summary (at most 60 words), plan_differences, open_items (what the test phase or a person must know) and ${OUTSIDE}`

const reviewPrompt = (p, r, C) => `You review one piece of step ${A.id}: ${p.id}, "${p.title}".${p.critical ? ' It is on a CRITICAL path (money, data safety or formats).' : ''}
${COMMON()}
You change nothing. The piece's files are finished and stand still: ${p.files.join(', ')}. Read git --no-optional-locks -C ${ROOT} diff ${C.head} -- <those files>, and the whole files where you need them.
Its work was: ${p.work}
The builder says: ${r.summary}${r.plan_differences.length ? ` Differences from the plan: ${JSON.stringify(r.plan_differences)}` : ''}
Look for: a point of the work that is missing or different; wrong logic, a missed case, a wrong name, import or signature against the contract; a test that asserts something other than the stated behaviour, or that cannot fail; a user-facing limit, default or word with no source.
Report at most 8 findings, the most important first, each with the file, the line, the problem, the evidence (quote it) and the fix; put in also_files every other file the fix must change. No style preferences, and nothing you did not check in the code: no second reader sorts out a false finding. An empty list is a good answer. Return findings, count (how many findings the list holds) and covered.`

const brief = f => `[${f.severity}] ${filesOf(f).join(', ')}${f.line ? ` line ${f.line}` : ''}`
const told = f => `problem: ${f.problem}\n  evidence: ${f.evidence}\n  proposed fix: ${f.fix}`
const joinPrompt = (list, tag) => `Several reviewers, who did not see each other's work, reported findings on step ${A.id}. Every finding will be corrected by the owners of its files, all at the same moment. Put together what is the same fault, so that nobody does the same work twice.
${COMMON(true)}
You change nothing. The findings:
${list.map(f => `- id ${f.id} ${brief(f)}\n  problem: ${f.problem}\n  evidence: ${String(f.evidence).slice(0, 400)}\n  proposed fix: ${f.fix}`).join('\n') || '- none this time'}

Return faults. Each is one fault:
- ids: every finding that is this same fault. Two findings are the same fault when one correction settles both. Findings that only touch the same file or subject stay apart. Every id is in exactly one fault.
- keep: the id whose problem and fix say it best and most completely.
- shared: when several files have to agree, the exact names, signatures, words or rule that they must share, in at most 60 words. The owners of the files work from this text without talking to each other. Empty when each file can be corrected from the finding alone.
- without: a file that one of its findings names and that certainly needs no change, with the reason. Every other file that a finding names stays with the fault.
- question: only when two findings ask for opposite things. Decide by the plan and the decisions newer than it. When they do not decide, take the reading that limits people least, write it in shared, and name the question here for a person.
Work from the findings. Open code only to settle a name that several files must share. Be quick and exact.${A.decisions ? `

Then read ${A.decisions}. It holds decisions that came after the builders started. Search the code for each. A decision that is not carried out and that no finding names is work too: return it in decisions, as a finding with every file that has to change.` : ''}`

const LENSES = [
  ['code', 'Read the cited lines, their callers and the tests. Is the problem there exactly as the finding says?'],
  ['plan', `Read ${A.plan ? 'the plan' : 'the rules'} and the notes above. Does ${A.plan ? 'the plan or a recorded decision' : 'a rule or a recorded decision, also one in the comments, documents and history of the code,'} require what the finding asks? A finding that asks for something ${A.plan ? 'the plan' : 'they'} rejected is not real.`],
  ['effects', 'Take the proposed fix as applied. Would it break a caller, a test, recorded data or a project rule? When the problem is real and the fix is wrong, answer real true and give a better fix.'],
]
const show = it => `- id ${it.id} [${it.severity}] ${it.files.join(', ')}${it.keep.line ? ` line ${it.keep.line}` : ''}
  ${told(it.keep)}${it.sources.length > 1 ? `\n  the same fault as other reviewers reported it: ${it.sources.filter(s => s !== it.keep).map((s, i) => `(${i + 1}) ${filesOf(s).join(', ')}: ${s.problem} Fix: ${s.fix}`).join(' ')}` : ''}${it.shared ? `\n  what all its files must share: ${it.shared}` : ''}`
const checkPrompt = (items, what, lens, joined) => `You check review findings on ${what} of step ${A.id}. They are on a CRITICAL path (money, data safety or formats).
${COMMON(joined)}
You change nothing. The files of these findings stand still while you read them in the folder. Open the code for every finding, at least one search or read each.
Your lens: ${lens[1]}
Be sceptical: a finding is real only when the code or the plan shows it.
${items.map(show).join('\n')}
Return one verdict for every id: real, reason (at most 50 words, with what you read), and better_fix only when the proposed fix is wrong.`

const CLAIMS = `${ROOT}-claims/${A.base.slice(0, 8)}`
const fixPrompt = (items, g, r, me) => `You correct ${r.records ? 'the record files' : 'faults in ' + r.what} of step ${A.id}.${items.some(it => it.critical) ? ' Some of it is on a CRITICAL path (money, data safety or formats). Be exact.' : ''}
${COMMON(r.claims || r.records, r.at)}
Your files: ${g.files.join(', ')}
${r.claims ? `In the hands of others at this moment, and never yours: ${r.held(g).join(', ') || 'nothing'}. They can be half written: read each as it was before this round, with git -C ${ROOT} show ${head}:<path>${r.held(g).some(f => latest.has(key(f))) ? `, but these with git -C ${ROOT} show <id>: ${r.held(g).filter(f => latest.has(key(f))).map(f => `${f} ${latest.get(key(f))}`).join(', ')}` : ''}. All other files of the code stand still.
A file that is neither yours nor theirs you may take when your correction is wrong or incomplete without it: the test of your code, a caller, a new file. Claim it first, with N for its path with _ in place of every /: mkdir -p ${CLAIMS}/${r.tag} && mkdir ${CLAIMS}/${r.tag}/N && echo "${me}" > ${CLAIMS}/${r.tag}/N/by. When that succeeds, the file is yours for this round. When it says that the folder exists, read ${CLAIMS}/${r.tag}/N/by: with "${me}" in it the file is yours already, because an earlier agent on your job took it, so go on from what is there; otherwise another fixer has it: leave it alone and report the change in outside.` : r.records ? `They are yours alone. You may create a new file only where the record files are: ${A.records.join(', ')}.` : 'They are yours alone. Beside them you may only create a new file that your correction needs.'}
1. Before you change a file, run git -C ${ROOT} hash-object -w <file> and note the id it prints (before). Run it again when you are done with the file (after). This is the one git command that writes which you may use; the reviewer reads your change from the two ids. For a file that did not exist, before is "none". When git diff shows an unfinished change of these same faults in a file, an earlier fixer stopped there: go on from it, and take as before the version of the last commit (git -C ${ROOT} rev-parse HEAD:<path>).
2. For each fault, first check it yourself in the code and find its cause. Nobody checked it before you${items.some(it => it.critical && !it.sure) ? ', except where checkers are named' : ''}.
   - It is wrong, or a decision or the plan says otherwise: change nothing and say why (rejected).
   - It was right and is already corrected in the code as it stands: change nothing, answer fixed, and name in the note what corrects it.
   - It is right: ask what the proposed fix would break (a caller, a test, recorded data, a rule of the project), and find the better one when it breaks something. Correct the cause in the place that owns it, not the symptom, with the test that shows it (fixed).
   - Its files are in several hands: every owner does its part at this moment. Do the part that lies in your files, completely, and use what all its files must share exactly as it is written. When other owners carry the whole correction and your files require no change for it, say so (nothing).
   - Its cause lies in a file that neither you nor its other owners have: report the change in outside, with the id of this fault in its field for, and answer elsewhere.
3. Keep every other behaviour as it is. Never weaken or skip a test. ${OWN_CHECK}.${r.records ? `
4. These are the record files of the whole step, and nobody else writes them. Read all the requests before you write: several can name the same entry, number or count, so settle them together, give each decision one number, and state counts as they are when you have finished. Check each statement against the code as it stands now, not against the request. A file that a command generates is not written by hand: answer rejected with the note "generated".` : ''}
${items.map(it => `${show(it)}${it.votes === undefined ? '' : `\n  checkers: ${it.judged ? '' : 'too few answered, so check this one with extra care. '}${it.notes.join(' | ')}`}`).join('\n')}
Return for every id its outcome (fixed, nothing, elsewhere, rejected or not-done) and a note of at most 40 words; files (each file you changed, with before and after); and ${OUTSIDE}`

const fixReviewPrompt = (items, changed, passed, r) => `You review corrections in ${r.what} of step ${A.id}: only the corrections.
${COMMON(r.claims || r.records, r.at)}
You change nothing. What was changed:
${changed.map(x => `- ${path(x.file)}: ${x.before === 'none' ? `new file, git -C ${ROOT} show ${x.after}` : `git -C ${ROOT} diff ${x.before} ${x.after}`}`).join('\n') || '- nothing: every fault was rejected or passed on'}
The faults, and what the owner of each part says:${items.length ? '' : ' none, so read only what was changed'}
${items.map(it => `- ${it.id} ${it.files.join(', ')}: ${it.keep.problem}${it.sources.filter(x => x !== it.keep).map(x => `\n  also reported as (${filesOf(x).join(', ')}): ${x.problem}`).join('')}${it.shared ? `\n  what its files must share: ${it.shared}` : ''}${it.without.length ? `\n  left out as needing no change: ${it.without.map(w => `${path(w.file)} (${w.reason})`).join('; ')}` : ''}${[...it.parts].filter(([, x]) => x).map(([g, x]) => `\n  owner of ${g.files.filter(f => it.files.some(h => key(h) === key(f))).join(', ')}: ${x.outcome}, ${x.note}`).join('')}`).join('\n')}
${passed.length ? `The fixers passed these on to the files' next owner. They are known, so do not report them again:${passed.map(f => `\n- ${path(f.file)}: ${f.problem.slice(0, 160)}`).join('')}\n` : ''}Look at each fault as a whole: is it gone in all its files, with everything that was reported of it, and do the parts of its owners fit together in names, signatures, words and order? Is a rejection wrong, or did one owner reject what another one corrected? Did a change add a new fault or weaken a test? Report only that, at most ${Math.max(8, items.length + 4)} findings, with evidence. Every fault above that is not gone is in the list. An empty list is a good answer. Return findings, count (how many findings the list holds) and covered.`

const seamPrompt = (area, C, known) => `You review one side of step ${A.id} as a whole, after its pieces were built by separate builders at the same time.
${COMMON()}
You change nothing. Every file of the code stands still now. Read git --no-optional-locks -C ${ROOT} diff ${A.base} -- <path>, and whole files where you need them.
Your side: ${area.look}
Each piece had its own review, so report only what shows when the pieces are read together.${A.decisions ? ` Decisions in ${A.decisions} came after the builders started and are given to the owners of the files anyway, so do not report that they are not carried out.` : ''}${(A.records || []).length ? ' The record files are being written at this moment from the requests of the builders, so do not report that they lack an entry that is known already.' : ''} Known already: ${known.length ? known.map(k => `\n- ${k}`).join('') : 'nothing'}
Report at most 12 findings, the most important first, each with file, line, problem, evidence and fix; put in also_files every other file the fix must change. Nothing you did not check in the code: no second reader sorts out a false finding. An empty list is a good answer. Return findings, count (how many findings the list holds) and covered.`

// Between two rounds the record writer may be at work, so its files stay out of that commit.
const SPARED = (A.records || []).map(path).filter(f => !/^([a-z]:|\/|\.\.)/i.test(f)).map(f => ` ':(exclude,icase)${f}'`).join('')
const commitPrompt = (what, last, between) => `Commit the work in ${ROOT}. Change no file by hand. ${between && SPARED ? 'Another agent may write the record files at this moment, so the commands below leave them out. When git says that one of these paths is ignored, that is no fault: go on with the commit. Nobody changes any other file now.' : 'No other agent writes in the folder now.'}
1. git -C ${ROOT} symbolic-ref --short HEAD must print ${A.branch}. If it does not, stop: return that branch, the head, and a note.
2. ${last && A.generate ? `Write the generated files with this command, in ${ROOT}: ${A.generate}\n   When it fails, answer generated false, with its last lines in note, and go on.\n3. ` : ''}git -C ${ROOT} add -A${between && SPARED ? ` -- .${SPARED}` : ''}, then git -C ${ROOT} commit -m "step ${A.id}: ${what}", with no trailer. When there is nothing to commit, go on. Do not push.
${last && A.generate ? 4 : 3}. Return branch, head (git -C ${ROOT} rev-parse HEAD), left (each line of git -C ${ROOT} status --porcelain --untracked-files=all${between && SPARED ? ` -- .${SPARED}` : ''}), changed (each line of git -C ${ROOT} diff --name-only ${from} HEAD), generated (${last && A.generate ? 'true only when the command of step 2 ended without an error' : 'true'}) and note (anything that did not go as written here, or an empty text).`

// With {folder} in it the check runs in a work tree of its own, so nobody has to stop writing for it.
const APART = Boolean(A.check) && A.check.includes('{folder}')
const PLACE = APART ? `${ROOT}-check` : ROOT
const testPrompt = (n, prev, early) => `You run the check of step ${A.id}, run ${n}${!early ? ' on the finished work' : round ? `, beside the work: what ${round} rounds corrected is in it, others correct more at this moment, and the record files are not up to date` : ', early: the pieces are built, the joins between them are being reviewed, and the record files are not written yet'}.
Repo: ${A.repo || 'see its CLAUDE.md'}. The commit to check: ${head}. What this run changed: git -C ${ROOT} diff --name-only ${A.base} ${head}.
${APART ? `The check has a work tree of its own, ${PLACE}. Others write in ${ROOT} at this moment, so open no file and run nothing there, and use only its git history. If ${PLACE} does not exist, make it: git -C ${ROOT} worktree add --detach ${PLACE} ${head}. If it exists and git -C ${PLACE} symbolic-ref -q HEAD prints a branch, somebody else uses it: stop and answer ran false. Otherwise an earlier run of this check made it: git -C ${PLACE} checkout --detach --force ${head}. This is the one use of git that writes which you have.` : `Folder: ${ROOT} (branch ${A.branch}). No other agent writes in it now.`}
${A.rules ? `\nRules of the project that bear on this step:\n${A.rules}\n` : ''}
The check, and how to choose what it covers:
${APART ? A.check.split('{folder}').join(PLACE) : A.check}

1. You change no file, and you run nothing but this check and what reads its output. Where the check takes test files, name every test file that this run changed and every test file that covers a file it changed (search the tests for the changed modules' names).${prev ? ` This is a later run, so name only the test files that failed in the run before, and those that cover what was changed since then: git -C ${ROOT} diff --name-only ${prev.head} ${head}. What passed before and was not touched is not run again. Everything that has no result yet is run too: what the run before never reached, because it was cut off or because an earlier part failed (a type check before the tests). It failed in: ${failed.length ? failed.map(f => `${filesOf(f).join(', ')} (${String(f.evidence).slice(0, 160)})`).join('; ') : 'nothing'}. When you cannot name every test that failed before, run the whole selection again. The run before ended with:\n${prev.output.slice(-1500)}\n${prev.left_out.length ? `It left these out. Run now each one that it left out as "not written yet" or without a result: ${prev.left_out.join('; ')}\n` : ''}` : ''}
   Leave out a test that measures time or load, or that is known to run for minutes (search the chosen files for long durations and waits): the whole suite runs it after this. Name each in left_out with the reason. The one exception is such a test that the run itself changed.
2. Give each run a name or log of its own when the command takes one, so that you never read the output of an older run. Start it once, in the foreground, with the longest timeout the tool allows. If it goes to the background all the same, wait for that same run with one foreground command that ends when its output shows the end, and repeat that as often as it takes. A command in the background is stopped when you give your answer, so never answer while the check still runs, and never start a second one beside it. When it shows nothing new for ten minutes, look at what is still at work (on Windows with ps in Git Bash, and not with Get-CimInstance, tasklist or wmic, which can take minutes). A part that waits for something that never comes hangs: note what it waits for while it still hangs (its last lines, and on a build machine its processes), and then end only that part, each of its processes by its number. The check then gives the results of the other parts and ends by itself. End the rest of your run only when it still does not end.
3. ran is true only when the check itself ran to its end on this commit, also when you ended a part that hung and the check then ended by itself. A machine that did not answer or a command that did not start is ran false; try that once more first. After a lost connection or a time limit your run can still be at work on the build machine: look there before you start anything. When it is at work, wait for it and read its result there, or do as in point 2 when a part of it hangs. Leave nothing of your run behind: it can hold the folder, and the next check would wait for it. When nothing hung and only the time was too short, start the check once more for the parts that have no result; both runs together are then the check. A check that was cut off all the same is ran false, but what it showed is not lost: read which parts ended and how (what it printed, its logs and result files) and which one was still at work, and return findings for what failed and for what hangs (point 4). In every run, name in left_out each part that has no result, also one that never started because a part before it failed. passed is true only when every part of it passed. A failure that the text of the check above expects and calls no finding does not count against that: name each one in left_out, with the words of the text that expect it.${early ? ' The same holds in this early run for a failure that only says that a document, a register, a count or a generated file lacks something: name it in left_out as "not written yet".' : ''} output holds the last lines as they were printed, with the totals and exit codes.
4. For the failures, return findings. Read the failing code and test in ${PLACE} far enough to name the file that owns the fault: one finding for each cause, not for each failing line, with the other files that must change in also_files (paths as in the repo). evidence quotes the failure as it was printed, because the fixer cannot run the check. When a test is wrong because the behaviour changed on purpose, the test file owns the fault. Never propose to weaken or skip a test, or to silence the type check. For a part that hangs, find what it waits for. severity is high when something does not build, run or end, otherwise medium. No failure is left out: when there are very many, put those of one file in one finding.
Return ran, passed, command (as you ran it), output, left_out and findings.`

// ---- what the run keeps
const open = [], done = [], dropped = [], unreviewed = [], strays = [], left = [], questions = []
const owned = new Set()
const own = files => files.forEach(f => owned.add(key(f)))
let committed = true, contract = null, pieces = [], results = [], incoming = []

// ---- one round of corrections: every list has one fixer, all fix at once, and each fault is reviewed as a whole when all its owners are done
async function votes(faults, r) {
  const chunks = Array.from({ length: Math.ceil(faults.length / 12) }, (_, i) => faults.slice(i * 12, i * 12 + 12))
  await parallel(chunks.map((list, c) => async () => {
    const answers = (await parallel(LENSES.map(l => () => ask(checkPrompt(list, r.what, l, r.claims), { ...HIGH, as: 'reader', ruled: true, label: `check ${r.tag}${chunks.length > 1 ? `.${c + 1}` : ''} ${l[0]}`, phase: 'Check', schema: VERDICTS })))).filter(Boolean)
    for (const it of list) {
      const vs = answers.map(a => a.verdicts.find(v => v.id === it.id)).filter(Boolean), real = vs.filter(v => v.real).length
      // A fault that too few checkers answered is never counted as refuted: it goes to its fixers, marked.
      Object.assign(it, { votes: vs.length, judged: vs.length >= 2, notes: vs.map(v => `${v.real ? 'real' : 'not real'}: ${v.reason}${v.better_fix ? ` Better fix: ${v.better_fix}` : ''}`) })
      it.refuted = it.judged && real * 2 < vs.length
    }
  }))
}

async function fixRound(lists, r) {
  const faults = [...new Set(lists.flatMap(g => g.faults))]
  faults.forEach((it, i) => { it.id = `${r.tag}.${i + 1}`; it.parts = new Map() })
  // The parts of a fault stand in the order of its owners and not in the order in which they get done, so that a resumed run asks the same.
  for (const g of lists) for (const it of g.faults) it.parts.set(g, null)
  const answered = it => [...it.parts].filter(([, p]) => p)
  const name = i => lists.length === 1 && !r.numbered ? r.tag : `${r.tag}.${i + 1}`
  const has = (g, f) => g.files.some(x => key(x) === key(f))
  r.held = g => lists.filter(x => x !== g).flatMap(x => x.files)
  // Only the owners of faults on a critical path wait for checkers.
  const doubtful = faults.filter(it => it.critical && !it.sure), voted = doubtful.length ? votes(doubtful, r) : null
  const fixes = lists.map((g, i) => (async () => {
    own(g.files)
    if (g.faults.some(it => doubtful.includes(it))) await voted
    const items = g.faults.filter(it => !it.refuted)
    if (!items.length) return null
    const fx = await ask(fixPrompt(items, g, r, `fix ${name(i)}`), { ...HIGH, as: 'writer', ruled: true, label: `fix ${name(i)}`, phase: 'Fix', schema: FIXED })
    for (const it of items) it.parts.set(g, (fx && fx.results.find(x => x.id === it.id)) || { outcome: 'not-done', note: fx ? 'the fixer gave no answer for it' : 'the fixer stopped' })
    // Beside its own files a fixer may have new ones, and in a joined round what nobody held. Anything else was not its to change.
    for (const x of fx ? fx.files : []) {
      if (!has(g, x.file) && (r.claims ? isRecord(x.file) || isGenerated(x.file) || r.held(g).some(f => key(f) === key(x.file)) : x.before !== 'none' || (r.records && !isRecord(x.file)))) unreviewed.push(`${path(x.file)}, which fix ${name(i)} changed although it was not its file`)
      else own([x.file])
    }
    return fx
  })())
  // The owner of the file that a fault names first leads it. One reviewer reads everything that one owner leads, with the parts of all the others.
  const ownerOf = f => lists.findIndex(g => has(g, f))
  const leads = i => faults.filter(it => ownerOf(it.file) === i)
  const home = i => leads(i).length ? i : ownerOf(lists[i].faults[0].file)
  const reviews = await parallel(lists.map((g, i) => async () => {
    const led = leads(i), guests = lists.map((_, k) => k).filter(k => home(k) === i)
    if (!led.length) return []
    const owners = [...new Set([...led.flatMap(it => it.files.map(ownerOf)), ...guests])]
    const answers = await Promise.all(owners.map(k => fixes[k]))
    const items = led.filter(it => !it.refuted), names = (list, f) => list.some(it => !it.refuted && it.files.some(x => key(x) === key(f)))
    // What a fixer changed in a file that no fault names (a test, a caller) goes to the reviewer at its home.
    const changed = owners.flatMap((k, n) => (answers[n] ? answers[n].files : []).filter(x => names(items, x.file) || (guests.includes(k) && !names(faults, x.file))))
    if (!changed.length && items.every(it => answered(it).every(([, p]) => p.outcome === 'not-done'))) return []
    return review(fixReviewPrompt(items, changed, answers.filter(Boolean).flatMap(a => a.outside), r), { label: `review fix ${name(i)}` }, `the corrections ${name(i)}`)
  }))
  const next = reviews.flatMap(x => x || [])
  // A fixer that stopped may have left half a correction in the folder.
  if (r.claims) torn = (await Promise.all(fixes)).some((fx, i) => !fx && lists[i].faults.some(it => !it.refuted))
  // A change that a fixer requires is work and not a suspicion.
  for (const fx of await Promise.all(fixes)) if (fx) fx.files.forEach(x => latest.set(key(x.file), x.after))
  const asked = new Map((await Promise.all(fixes)).map((fx, i) => [lists[i], sure(fx ? fx.outside : [])]))
  asked.forEach(list => next.push(...list))
  for (const it of faults) {
    const parts = answered(it), some = o => parts.some(([, p]) => p.outcome === o)
    if (it.refuted) { dropped.push({ file: it.file, problem: it.keep.problem, also_reported: it.sources.filter(x => x !== it.keep).map(x => x.problem), votes: it.votes, notes: it.notes }); continue }
    // "Elsewhere" closes a fault only when the change that it needs was handed on under its name.
    const passed = parts.some(([g, p]) => p.outcome === 'elsewhere' && asked.get(g).some(f => f.for === it.id))
    const outcome = some('not-done') || !parts.length ? 'not-done' : some('fixed') ? 'fixed' : passed ? 'passed on' : parts.every(([, p]) => p.outcome === 'rejected') ? 'rejected' : 'not-done'
    done.push({ id: it.id, severity: it.severity, file: it.file, problem: it.keep.problem, also_reported: it.sources.filter(x => x !== it.keep).map(x => x.problem), outcome, owners: parts.length, note: parts.map(([, p]) => p.note).filter(Boolean).join(' | ') })
    // Every owner says that the others carry the fault, or one did not do its part: the whole fault goes to one owner.
    if (outcome === 'not-done') next.push(back(it))
    else if (outcome !== 'rejected') next.push(...it.sources.filter(f => (f.records || []).length).map(f => on(f, f.records, { records: [], line: undefined, sure: true, problem: `What these files have to say now that this is corrected in the code: ${f.problem}` })))
  }
  return next
}
// A fault that goes round again travels as one finding and keeps everything that was reported of it.
const back = (it, more = {}) => ({ ...it.keep, file: it.file, also_files: it.files.slice(1), again: it, ...more })

// Findings that are the same fault become one. The script, and not the agent, sees to it that every finding is in exactly one fault.
async function join(found, tag) {
  const old = found.filter(f => f.again).map(f => Object.assign(fault(f.again.sources, { keep: f.again.keep, shared: f.again.shared, without: f.waited ? f.again.without : [], whole: !f.waited }), { waited: Boolean(f.waited) }))
  const fresh = found.filter(f => !f.again)
  if (fresh.length < JOIN_FROM && !A.decisions) return [...old, ...fresh.map(f => fault([f]))]
  const byId = new Map(fresh.map((f, i) => [`${tag}-${i + 1}`, f]))
  const a = await ask(joinPrompt([...byId].map(([id, f]) => ({ ...f, id })), tag), { ...MEDIUM, as: 'reader', label: `join ${tag}`, phase: 'Join', schema: JOINED })
  const late = code(sure((a && a.decisions) || [])), joined = []
  // The rounds end when a look at the decisions finds nothing new.
  decided = !late.length
  if (A.decisions && !a) unreviewed.push('the decisions that came during the run')
  for (const x of a ? a.faults : []) {
    const ids = [...new Set(x.ids)].filter(i => byId.has(i))
    if (!ids.length) continue
    const sources = ids.map(i => byId.get(i))
    joined.push(fault(sources, { keep: ids.includes(x.keep) ? byId.get(x.keep) : sources[0], shared: x.shared, without: x.without }))
    ids.forEach(i => byId.delete(i))
    if (x.question) questions.push(x.question)
  }
  return [...old, ...joined, ...[...byId.values(), ...late].map(f => fault([f]))]
}

// ---- the record files: one writer at a time, beside the work on the code
// What comes from beside (the record writer, the early check) is taken in at fixed points and never at the moment it arrives, so
// that a resumed run asks the same questions in the same order and its finished agents answer from the record.
let writer = null, batches = 0
const beside = []
const writeRecords = () => {
  if (!ledger.length) return
  const batch = ledger.splice(0), n = ++batches, at = head
  writer = (writer || Promise.resolve()).then(async () => {
    if (stopped) { open.push(...batch); return }
    const files = unique(batch.flatMap(filesOf))
    log(`step ${A.id}: ${batch.length} requests for ${files.length} record files, written beside the other work`)
    const next = await fixRound([{ files, faults: batch.map(f => fault([f])) }], { tag: `records${n}`, what: 'the record files', records: true, at })
    // What is left of this batch goes to the next writer, twice at most.
    const tries = Math.max(...batch.map(f => f.tries || 0)) + 1, more = next.map(f => ({ ...f, sure: true, tries }))
    ;(tries > 2 ? open : beside).push(...more)
  }).catch(() => { open.push(...batch) })
}

// ---- commit and check
let stale = false, trouble = ''
const commit = async (what, label, last, between) => {
  const c = await ask(commitPrompt(what, last, between), { ...LIGHT, as: 'writer', label, phase: 'Commit', schema: COMMITTED })
  committed = Boolean(c && c.head && c.branch === A.branch && !c.left.length)
  trouble = !c || committed ? '' : `${c.branch !== A.branch ? `the folder is on ${c.branch}. ` : ''}${c.left.length ? `${c.left.length} files were left. ` : ''}${c.note}`.trim()
  if (!c || c.branch !== A.branch || !c.head) { log(`step ${A.id}: ${label} did not succeed${c ? `: ${c.note}` : ''}`); return }
  if (c.note) log(`step ${A.id}: ${label}: ${c.note.slice(0, 300)}`)
  stale = Boolean(last && A.generate && !c.generated)
  head = c.head
  if (committed) latest.clear()
  left.splice(0, left.length, ...c.left)
  strays.splice(0, strays.length, ...c.changed.filter(f => f && !owned.has(key(f)) && !isGenerated(f)))
}
const checks = []
let failed = []
let checked = A.check ? 'not run' : 'not asked for', runs = 0
const check = async early => {
  const n = ++runs, at = head, prev = checks.filter(c => c.ran || c.failures || c.left_out.length).pop(), name = early ? `the check beside the work (run ${n})` : `the check (run ${n})`
  const t = await ask(testPrompt(n, prev, early), { ...MEDIUM, as: 'reader', label: `test ${A.id} ${n}`, phase: 'Test', schema: CHECKED })
  if (t) checks.push({ head: at, early: Boolean(early), ran: t.ran, passed: t.ran && t.passed && !t.findings.length, command: t.command, output: t.output, left_out: t.left_out, failures: t.findings.length })
  // A check that was cut off answers for the parts that ended and for the one that did not, and names those without a result.
  if (!t || (!t.ran && !t.findings.length && !t.left_out.length)) { log(`step ${A.id}: ${name} did not run${t ? `: ${t.output.slice(0, 300)}` : ''}`); return null }
  failed = t.findings
  log(`step ${A.id}: ${name} ${!t.ran ? 'was cut off' : checks[checks.length - 1].passed ? 'passed' : 'failed'}${t.findings.length ? `, ${t.findings.length} causes` : ''}`)
  return t
}

// ---- the rounds
// `early` is the check that runs beside the work. After one that did not pass, its causes are corrected first: `due` is the number of
// rounds after which it runs again, and while one runs no other starts. Findings that are given come from such a check. `torn` says that
// a fixer of the last round stopped: what it left is not committed before its successor has finished it and a reviewer has read all of it.
let round = 0, early = null, due = A.findings ? 1 : Infinity, torn = false
let decided = !A.decisions
const checkBeside = () => { early = check(true); due = Infinity }
// Nobody changes the code while the findings of a round are joined. So what the rounds before corrected is committed then, and the
// check runs on that beside the round. What it finds needs a round after this one. So the last check, for which everybody waits, finds less.
const checkAgain = async most => {
  if (!APART || torn || round < due || round + 2 > most) return
  await commit(`corrections of round ${round}`, `commit ${A.id} round ${round}`, false, true)
  // A commit that was checked already would fail in the same way.
  if (committed && !stopped && !checks.some(c => c.head === head && (c.ran || c.failures))) checkBeside()
}
const joinedRound = async (last, most) => {
  const found = incoming.splice(0), tag = `j${round + 1}`, [all] = await Promise.all([join(found, tag), checkAgain(most)])
  round++
  // A fault only in tests waits one round when code changes in this one, so that a test is corrected once, against code that stands. Not
  // in the round before a check, which would only fail on it again.
  const wait = round < last && !(APART && round >= due) && all.some(it => !it.files.every(isTest)) ? all.filter(it => it.files.every(isTest) && !it.waited) : []
  incoming.push(...wait.map(it => back(it, { waited: true })))
  const faults = all.filter(it => !wait.includes(it)), lists = deal(faults)
  if (!lists.length) return
  log(`step ${A.id}: round ${round}, ${found.length} findings are ${all.length} faults, for ${lists.length} owners at once (the longest list has ${Math.max(...lists.map(g => g.faults.length))})${wait.length ? `; ${wait.length} in tests wait for the code` : ''}`)
  incoming.push(...code(await fixRound(lists, { tag, what: 'the joined step', numbered: true, claims: true })))
}
const takeEarly = async () => {
  const t = await early, causes = code(sure(t ? t.findings : []))
  early = null
  if (!t || !checks[checks.length - 1].passed) due = round + 1
  incoming.push(...causes)
  return causes.length
}
const work = async () => {
  phase('Fix')
  const first = round, most = first + ROUNDS + MORE
  let last = first + ROUNDS
  // serial: a round holds what the round before it left or asked for, in files that it had
  while (!stopped) {
    writeRecords()
    // What the check beside the work found goes into the round after the one that it ran beside, or into the next one when there is
    // nothing else. It gets a round also when the three are used up, and one more for what that round leaves: otherwise the last check
    // finds it again, and it stands open although it was corrected then.
    if (early && (round > first || !incoming.length)) {
      if (await takeEarly()) last = Math.min(Math.max(last, round + 2), most)
      writeRecords()
    }
    if ((incoming.length || !decided) && round < last) { await joinedRound(last, most); continue }
    if (incoming.length || !writer) break
    // Nothing else is left: what the record writers ask of the code, or left, gets a round in the same way.
    await writer
    writer = null
    incoming.push(...code(beside.splice(0)))
    if (incoming.length) last = Math.min(Math.max(last, round + 2), most)
    else if (!ledger.length) break
  }
  if (early) await takeEarly()
  if (writer) await writer
  writer = null
}
// What is left stays open, each finding as it was reported.
const rest = () => open.push(...[...incoming.splice(0), ...ledger.splice(0), ...beside.splice(0)].flatMap(f => f.again ? f.again.sources : [f]))

// ---- the run
if (A.findings) {
  for (const f of A.findings) if (f.critical) filesOf(f).forEach(x => criticalFiles.add(key(x)))
  incoming = code(sure(A.findings))
} else {
  phase('Contract')
  contract = await ask(contractPrompt(), { ...HIGH, as: 'writer', ruled: true, label: `contract ${A.id}`, phase: 'Contract', schema: CONTRACT })
  if (!contract || !contract.pieces.length) return { step: A.id, clean: false, stopped_on: contract ? 'the contract agent returned no pieces' : 'the contract agent gave no answer', head: A.base, folder: ROOT, branch: A.branch }
  from = head = contract.head

  // Two pieces that name the same file become one piece, so that no file has two builders whatever the cut says.
  const alias = {}, ids = new Set()
  for (const p of contract.pieces) { while (ids.has(p.id)) p.id += '-2'; ids.add(p.id) }
  let groups = []
  for (const p of contract.pieces) {
    const files = unique(p.files).filter(f => !isGenerated(f)), hit = groups.filter(g => files.some(f => g.files.some(x => key(x) === key(f))))
    groups = groups.filter(g => !hit.includes(g)).concat({ items: [...hit.flatMap(g => g.items), p], files: unique([...hit.flatMap(g => g.files), ...files]) })
  }
  pieces = groups.map(g => {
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
  for (const p of contract.pieces) if (!p.files.length) unreviewed.push(`piece ${p.id}, which names no file and was not built`)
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
  for (const p of pieces) { own(p.files); if (p.critical) p.files.forEach(f => criticalFiles.add(key(f))) }
  log(`step ${A.id}: ${pieces.length} pieces, ${pieces.filter(p => !p.needs.length).length} of them start at once`)

  phase('Build')
  const started = {}
  const build = p => started[p.id] ??= Promise.all(p.needs.map(n => build(byId[n]))).then(async prev => {
    if (!prev.every(r => r && r.built)) return null
    const opts = { ...(p.critical ? HIGH : MEDIUM), as: 'writer', ruled: true, label: `build ${p.id}`, phase: 'Build', schema: BUILT }
    const r = await ask(buildPrompt(p, contract), opts)
    if (!r || r.built) return r
    const s = await once(`An earlier builder of this piece did not finish it. It reported: ${JSON.stringify({ summary: r.summary, open_items: r.open_items, outside: r.outside })}\n\n${buildPrompt(p, contract)}`, { ...opts, ...HIGH, label: `build ${p.id} second` })
    return s ? { ...s, outside: [...r.outside, ...s.outside], plan_differences: [...r.plan_differences, ...s.plan_differences], open_items: [...r.open_items, ...s.open_items] } : r
  })
  const builders = parallel(pieces.map(p => async () => {
    const b = await build(p)
    if (!b || !b.built) return { piece: p, built: false, build: b, outside: b ? b.outside : [] }
    // A piece is corrected once and that is reviewed once. What is left then goes to the joined rounds, so no piece holds up the others.
    const all = await review(reviewPrompt(p, b, contract), { label: `review ${p.id}` }, `piece ${p.id}`), found = forCode(all), mine = new Set(p.files.map(key))
    const here = found.filter(f => filesOf(f).every(x => mine.has(key(x)))), there = found.filter(f => !here.includes(f))
    const next = here.length ? await fixRound([{ files: p.files, faults: here.map(f => fault([f])) }], { tag: p.id, what: `piece ${p.id}` }) : []
    return { piece: p, built: true, build: b, outside: [...sure(b.outside), ...forRecords(all), ...there, ...next] }
  }))
  const contractCheck = review(contractCheckPrompt(contract), { label: `check contract ${A.id}` }, 'the contract')
  // A barrier: the joins between pieces can be read only when every piece is in.
  const [ran, cc] = [await builders, await contractCheck]
  results = ran.map((r, i) => r || { piece: pieces[i], built: false, build: null, outside: [] })
  incoming = code([...cc, ...results.flatMap(r => r.outside)])

  if (results.some(r => !r.built)) {
    log(`step ${A.id}: not built: ${results.filter(r => !r.built).map(r => r.piece.id).join(', ')}. The joins are not reviewed until every piece is in`)
    unreviewed.push('the joins between the pieces')
    rest()
  } else {
    await commit('pieces', `commit ${A.id} pieces`)
    // The check of the pieces and the record files start beside the review of the joins.
    const requested = [...ledger]
    if (APART && committed) checkBeside()
    writeRecords()
    phase('Review')
    const chunk = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n))
    const list = c => c.map(p => `${p.id} [${p.files.join(', ')}]`).join('; ')
    const tested = pieces.filter(p => p.files.some(isTest))
    const areas = [
      ...chunk(pieces, 8).map((c, i) => ({ tag: `joins ${i + 1}`, look: `the joins around these pieces: ${list(c)}. For everything they export and everything they use from another piece: do both sides agree on the name, signature, types, units, order, errors and empty cases? Does any "not built" stub remain? Does code outside the step that calls them still hold?` })),
      ...chunk(pieces, 8).map((c, i) => ({ tag: `plan ${i + 1}`, look: `the plan, bullet by bullet, for what these pieces deliver: ${list(c)}. Is each bullet built, and does each user, agent or operator get it on every way in that the plan names?` })),
      ...chunk(tested, 6).map((c, i) => ({ tag: `tests ${i + 1}`, look: `the new and changed tests of these pieces: ${list(c)}. Does each match the code as it was written, and would it fail if the behaviour were wrong? Which behaviour of the code that they cover has no test?` })),
      // A check that runs now finds the older tests that fail. Without one, somebody has to search for them.
      ...(early && tested.length ? [] : [{ tag: tested.length ? 'older tests' : 'tests', look: `the tests.${tested.length ? '' : ' Does each new test match the code as it was written, and would it fail if the behaviour were wrong?'} For each behaviour that the step changes in existing code, search the older tests for the names, words and values, and report every one that would now fail.` }]),
      { tag: 'rules', look: `the project's rules (${(A.rule_files || []).length ? A.rule_files.join(', ') : 'its CLAUDE.md'}, and the rules above): a user-facing limit, default or word with no source, a document that says something the code does not do, a list, count or census that a new thing must be added to.` },
      ...(criticalFiles.size ? [{ tag: 'critical', look: `money, data safety and formats, across: ${[...criticalFiles].join(', ')}. Follow each amount, each deletion and each recorded or sent format from end to end through the pieces.` }] : []),
    ]
    const known = [...incoming, ...requested, ...done].map(f => `${path(f.file)}: ${f.problem.slice(0, 120)}`).sort()
    const seams = await parallel(areas.map(a => () => review(seamPrompt(a, contract, known), { label: `review ${a.tag}` }, `the side "${a.tag}"`)))
    incoming.push(...code(seams.flatMap(x => x || [])))
  }
}

const complete = !results.some(r => !r.built)
if (complete) await work()
rest()
await commit(complete ? (A.findings ? 'fixes' : 'joined fixes') : 'pieces, incomplete', `commit ${A.id}`, complete)

// The check runs on a commit, so what passed is exactly what `head` names.
// serial: each run of the check answers for the fixes of the run before it
for (let n = 1; A.check && complete && committed && !stopped; n++) {
  phase('Test')
  const t = await check(false)
  if (!t) { checked = 'not run'; break }
  checked = checks[checks.length - 1].passed ? 'passed' : t.ran || t.findings.length ? 'failed' : 'not run'
  if (checked === 'passed') break
  if (n === CHECKS || (t.ran && !t.findings.length)) { open.push(...t.findings); break }
  // Cut off before anything failed: nothing is to be corrected, and what has no result yet is run next.
  if (!t.findings.length) continue
  incoming.push(...code(sure(t.findings)))
  due = round + 1
  await work()
  rest()
  await commit(`fixes after check ${runs}`, `commit ${A.id} ${runs}`, true)
}

// A decision can come after the last round. One more look keeps the run from calling itself clean without it.
if (A.decisions && complete && committed && !stopped) {
  // One that asks only for the record files waits in the ledger, for a writer that no longer comes.
  const late = [...(await join([], 'last')).flatMap(it => it.sources), ...ledger.splice(0)]
  if (late.length) log(`step ${A.id}: ${late.length} decisions came too late for this run and stand in still_open`)
  open.push(...late)
}
if (!decided && !stopped) unreviewed.push('the decisions that came during the run, after the last round')

if (stale) unreviewed.push('the generated files: their command failed')
const notBuilt = results.filter(r => !r.built).map(r => r.piece.id)
const asFinding = f => ({ severity: f.severity, file: path(f.file), also_files: [...(f.also_files || []), ...(f.records || [])].map(path), line: f.line, problem: f.problem, evidence: f.evidence, fix: f.fix, ...(f.critical || filesOf(f).some(x => criticalFiles.has(key(x))) ? { critical: true } : {}) })
return {
  step: A.id,
  // Without a check, clean says nothing about tests: none ran in this run.
  clean: committed && !stopped && (!A.check || checked === 'passed') && !notBuilt.length && !open.length && !unreviewed.length && !strays.length && !left.length,
  ...(stopped || !committed ? { stopped_on: stopped || `the last commit did not succeed${trouble ? `: ${trouble}` : ''}`, go_on: trouble && !stopped
    ? 'remove the cause, commit the folder by hand and run the check; a resumed run would only repeat the recorded answer'
    : 'the same call with resumeFromRunId, after the limit resets: finished agents answer from the record, and the folder keeps every file' } : {}),
  folder: ROOT, branch: A.branch, contract: contract && contract.head, head, committed, checked, checks,
  not_built: notBuilt, still_open: open.map(asFinding), to_decide: questions, not_reviewed: unreviewed, files_changed_without_owner: strays, files_not_committed: left,
  pieces: results.map(r => ({ id: r.piece.id, files: r.piece.files, critical: r.piece.critical, built: r.built, summary: r.build ? r.build.summary : '',
    plan_differences: r.build ? r.build.plan_differences : [], open_items: r.build ? r.build.open_items : [] })),
  fixes: done, refuted: dropped,
}
