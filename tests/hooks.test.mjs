// The hook and the width tool, run as Claude Code runs them: node --test tests/hooks.test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const run = (file, args, input = '') => spawnSync(process.execPath, [join(ROOT, file), ...args], { input, encoding: 'utf8' })
const check = tool_input => {
  const r = run('hooks/swarm.mjs', ['check'], JSON.stringify({ tool_input }))
  assert.equal(r.status, 0, r.stderr)
  return r.stdout ? JSON.parse(r.stdout) : null
}

test('a new session gets the rule, with a build script that exists', () => {
  const said = run('hooks/swarm.mjs', ['session']).stdout
  assert(existsSync(/builds and fixes run on (.*?swarm-build\.js)/.exec(said)[1]))
})

test('a script without the line is refused, and the refusal says what to add', () => {
  const out = check({ script: 'await agent("x")' }).hookSpecificOutput
  assert.equal(out.permissionDecision, 'deny')
  assert.match(out.permissionDecisionReason, /\/\/ swarm: no, </)
})

test('a script with the line runs, and the user is told the choice', () => {
  const yes = check({ script: 'x\n// swarm: by area, nothing waits\r\ny' })
  assert.equal(yes.systemMessage, 'Workflow with a swarm: by area, nothing waits')
  assert.equal(yes.hookSpecificOutput.permissionDecision, undefined)
  assert.match(yes.hookSpecificOutput.additionalContext, /by area, nothing waits/)
  assert.equal(check({ script: '// swarm: no, 3 pieces, three fixes' }).systemMessage, 'Workflow without a swarm: 3 pieces, three fixes')
})

test('a "no" needs the number of single pieces, and from 15 on a reason that makes more agents useless', () => {
  const answer = line => {
    const out = check({ script: `// swarm: ${line}` })
    return out.hookSpecificOutput.permissionDecision === 'deny' ? out.hookSpecificOutput.permissionDecisionReason : 'runs'
  }
  for (const line of ['no', 'No.', 'no, ten groups of files', 'no because six areas are few']) assert.match(answer(line), /does not give the number of single pieces/, line)
  for (const line of ['no, 45 pieces, they fall into ten groups', 'no, 15 pieces, none of them waits for another']) assert.match(answer(line), /says no to \d+ pieces/, line)
  for (const line of ['no, 14 pieces, seven agents are enough', 'no, 1 piece, a single fix', 'no, 26 pieces, all go through one database connection', 'no, 41 pieces, one change in all callers',
    'no, 18 pieces, each waits for the one before', 'no, 24 single pieces, one agent does them in minutes', 'no, 30 pieces, low usage', 'no, 20 pieces, the user asked for none', '45 faults, one agent each']) assert.equal(answer(line), 'runs', line)
})

test('a split that starts with the word "no" is not read as a refusal', () => {
  assert.equal(check({ script: '// swarm: no two parts share a file' }).systemMessage, 'Workflow with a swarm: no two parts share a file')
})

test('the build script passes its own check', () => {
  assert.match(check({ scriptPath: join(ROOT, 'skills/swarm/swarm-build.js') }).systemMessage, /^Workflow with a swarm: /)
})

test('the build script names two agent types that exist, small and with file and shell tools only', () => {
  const [, reader, writer] = /const TYPES = \{ reader: 'swarm:(\w+)', writer: 'swarm:(\w+)' \}/.exec(readFileSync(join(ROOT, 'skills/swarm/swarm-build.js'), 'utf8'))
  for (const [name, tools] of [[reader, 'Read, Grep, Glob, Bash'], [writer, 'Read, Edit, Write, Grep, Glob, Bash']]) {
    const lines = readFileSync(join(ROOT, 'agents', `${name}.md`), 'utf8').split(/\r?\n/)
    for (const line of [`name: ${name}`, `tools: ${tools}`, 'omitClaudeMd: true']) assert(lines.includes(line), `${name}: ${line}`)
  }
})

test('a saved workflow, a missing file and an unreadable input are left alone', () => {
  assert.equal(check({ name: 'saved' }), null)
  assert.equal(check({ scriptPath: join(ROOT, 'gone.js') }), null)
  assert.equal(run('hooks/swarm.mjs', ['check'], 'not json').stdout, '')
})

test('the width of a run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'swarm-'))
  try {
    const file = join(dir, 'wf_1.json'), m = 60000
    const agent = (start, minutes, label) => ({ type: 'workflow_agent', label, startedAt: 1 + start * m, durationMs: minutes * m })
    // One alone for 2 minutes, then three at once for 2 minutes; one agent never finished. Who was alone for a minute or more is named.
    writeFileSync(file, JSON.stringify({ workflowName: 'w', workflowProgress: [agent(0, 2, 'first'), agent(2, 2, 'a'), agent(2, 2, 'b'), agent(2, 2, 'c'), { type: 'workflow_agent', startedAt: 1 }] }))
    assert.equal(run('skills/swarm/width.mjs', [file]).stdout.trim(),
      'w: 4 agents in 4 minutes, 2.0 at once on average, 3 at most, one alone for 50% of the time, longest alone: first (2.0 minutes) (1 more did not finish and are not counted, so these figures are too low)')
  } finally {
    rmSync(dir, { recursive: true })
  }
})
