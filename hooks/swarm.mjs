// Has the session decide, for each workflow, whether a swarm helps, and has it say so.
//   node swarm.mjs session   SessionStart hook: prints the rule
//   node swarm.mjs check     PreToolUse hook on Workflow: refuses a script that does not state the decision,
//                            and passes the decision on to the user
// A script states it in one comment line: `// swarm: <how the work is split>` or `// swarm: no, <reason>`.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'skills', 'swarm', 'swarm-build.js').replace(/\\/g, '/')
const MARK = /\/\/\s*swarm:\s*(\S[^\r\n]*)/

const RULE = `Swarm is your decision for each task. Before you write a workflow, decide it yourself, without asking. \
Use a swarm when the work falls into about 15 or more parts that do not wait for each other: reading, checking or research by \
area, a large batch of separate faults, or a plan step across many files. Do not use it for a handful of fixes, one change that \
runs through many files, work in a fixed order, or agents that all call one server or machine. When you use it, load the \
swarm:swarm skill first (builds and fixes run on ${SCRIPT}), and run at most two large swarms at a time on one computer. If the \
user asks for a swarm, or for none, that settles it. Tell the user in one line what you chose and why. This is not a reason to \
start a workflow: the usual rules on when to use one still hold.`

function check() {
  let script
  try {
    const input = JSON.parse(readFileSync(0, 'utf8')).tool_input || {}
    script = input.scriptPath ? readFileSync(input.scriptPath, 'utf8') : input.script
  } catch {
    return // An input that cannot be read is the Workflow tool's to report.
  }
  if (!script) return // A saved workflow, started by its name.
  const mark = MARK.exec(script)
  if (!mark) {
    return {
      permissionDecision: 'deny',
      permissionDecisionReason: `${RULE} This script does not say what you decided. Add one line and run it again: \
\`// swarm: <how the work is split, and what the widest step waits for>\` or \`// swarm: no, <why it does not help here>\`.`,
    }
  }
  const said = mark[1].trim()
  const no = /^no\s*(?:[,.:;-]\s*|$)/i.exec(said)
  const line = no ? `Workflow without a swarm: ${said.slice(no[0].length) || 'no reason given'}` : `Workflow with a swarm: ${said}`
  return {
    line,
    additionalContext: `The user wants to be told this in the chat. In your next message, say in one plain sentence what this \
workflow does, whether it uses a swarm, and why, unless you already said so just before starting it. The script says: ${line}`,
  }
}

const mode = process.argv[2]
if (mode === 'session') console.log(RULE)
else if (mode === 'check') {
  const answer = check()
  if (answer) {
    const { line, ...rest } = answer
    console.log(JSON.stringify({ ...(line && { systemMessage: line }), hookSpecificOutput: { hookEventName: 'PreToolUse', ...rest } }))
  }
} else {
  console.error('usage: node swarm.mjs session | check')
  process.exit(2)
}
