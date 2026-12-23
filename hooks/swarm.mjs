// Has the session decide, for each workflow, whether a swarm helps, and has it say so.
//   node swarm.mjs session   SessionStart hook: prints the rule
//   node swarm.mjs check     PreToolUse hook on Workflow: refuses a script that does not state the decision,
//                            and passes the decision on to the user
// A script states it in one comment line: `// swarm: <how the pieces are split>` or `// swarm: no, <number> pieces, <reason>`.
// A "no" gives the number, because without it sessions counted their own groups: 45 faults became "ten groups, so no swarm".
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'skills', 'swarm', 'swarm-build.js').replace(/\\/g, '/')
const MARK = /\/\/\s*swarm:\s*(\S[^\r\n]*)/
const COUNT = /\b(\d+)\s+(?:single\s+)?pieces?\b/i
const FROM = 15 // pieces; from here on "no" has to name what makes more agents useless
const WHY_NOT = /\b(?:one|single|same)\s+(?:\w+\s+)?(?:server|machine|browser|connection|account|file|change)\b|\beach waits\b|\bone after\b|\bfixed order\b|\bminutes?\b|\busage\b|\bthe user\b/i

const RULE = `Swarm is your decision for each task. Before you write a workflow, decide it yourself, without asking. \
First count the single pieces, before you group them: each fault, each file to write, each page or question, and for reading each \
file or small area. 40 faults in eight groups of files are 40 pieces, not eight. From about 15 pieces on, use a swarm: an agent for \
each piece, or for two or three that share a file. With fewer, still cut a part again when it would keep one agent at work while \
the others wait. Do not use a swarm, whatever the count, when all pieces go through one server, machine, browser or connection, when \
they have to follow each other, when they are one change that runs through many files, or when one agent does all of them in a few \
minutes. When you use it, load the swarm:swarm skill first (builds and fixes run on ${SCRIPT}), and run at most two large swarms at a time on one computer. If the \
user asks for a swarm, or for none, that settles it. Tell the user in one line what you chose and why. This is not a reason to \
start a workflow: the usual rules on when to use one still hold. The script says the decision in one line: \
\`// swarm: <how the pieces are split, and what the widest step waits for>\` or \
\`// swarm: no, <number of single pieces> pieces, <why it does not help here>\`.`

const refuse = why => ({ permissionDecision: 'deny', permissionDecisionReason: `${RULE} ${why} Correct the line and start the workflow again.` })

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
  if (!mark) return refuse('This script does not say what you decided.')
  const said = mark[1].trim()
  const no = /^no(?:\s*[,.:;-]\s*|\s+(?=because|since|swarm)|\s*$)/i.exec(said)
  const count = COUNT.exec(said)
  if (no && !count) return refuse(`The line of this script says no and does not give the number of single pieces: "${said.slice(0, 200)}".`)
  if (no && Number(count[1]) >= FROM && !WHY_NOT.test(said)) {
    return refuse(`This script says no to ${count[1]} pieces. If more agents would really not help, name the reason in these words: \
one server (machine, browser, connection, account, file), each waits for the one before, one change, a few minutes, low usage, or the \
user asked for none. Otherwise split it as a swarm.`)
  }
  const line = no ? `Workflow without a swarm: ${said.slice(no[0].length)}` : `Workflow with a swarm: ${said}`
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
