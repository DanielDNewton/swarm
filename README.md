# swarm

A plugin for Claude Code that cuts a workflow into many small pieces that start
together, so that far more agents work at once. Claude decides for each task whether
that helps, and tells you what it chose and why.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install swarm --marketplace DanielDNewton/swarm
```

Or from a shell:

```
claude plugin install swarm --marketplace DanielDNewton/swarm
```

Sessions that were already open load it after `/reload-plugins`.

To get a newer version later, run both of these. The first one fetches the list, and
without it the second one finds nothing new:

```
claude plugin marketplace update swarm
claude plugin update swarm@swarm
```

The plugin requires Node.js on the path, and a Claude Code version that has the Workflow
tool. It was built and used on Claude Code 2.1.354, in VS Code on Windows. Other versions
and systems are not tested. It sends nothing over the network.

## What it does

There is no command and no switch. The plugin adds five things:

- **A rule at the start of each session.** Before Claude writes a workflow, it decides
  whether a swarm helps.
- **A check on each workflow.** A script starts only when it states the decision, in one
  line: `// swarm: <how the pieces are split>` or `// swarm: no, <number> pieces, <reason>`.
  That line is shown to you, and Claude is told to say it in the chat. A "no" to 15 pieces
  or more starts only when it names a reason that makes more agents useless, such as one
  server. The check reads the line and does not count the pieces itself. A saved workflow
  that is started by its name is not checked.
- **A build script,** `swarm-build.js`, that Claude uses for builds and for batches of
  fixes.
- **A reading script,** `read-build.js`. Agents that had no part in a build read it, and
  fresh agents test each finding. In its first use 40 agents read the critical programs of
  a build that had been stopped and whose tests nearly all passed. In 9 minutes they
  confirmed 40 faults, four of them serious. 39 were then corrected, and one turned out
  to be no fault. In its second use the build had ended well and every test passed, and
  they still found 24.
- **Two small agent types** for these scripts. They start with about 7,000 tokens. A usual
  agent starts with the full text of your rules files, memory and tool lists, which was
  about 55,000 tokens in our project. The small ones do not load your CLAUDE.md, so the
  script uses them only when it is told which files hold the project's rules.

To overrule Claude, say so in the task: "use a swarm for this", or "no swarm". The
plugin does not make Claude start workflows more often.

## When a swarm helps

It helps when there are about 15 or more pieces that do not wait for each other. A piece is
one fault, one file, one page or one question, counted before anybody groups them: 40 faults
in eight groups of files are 40 pieces. Extra agents in other work only wait.

| Work | Swarm? |
| --- | --- |
| Reading, checking or research that splits by area | Yes |
| A large batch of separate faults | Yes |
| A plan step across many files | Yes |
| A handful of fixes | No |
| One change that runs through many files | No |
| Work in a fixed order, such as a merge or a deploy | No |
| Agents that all call one server or machine | No |

What we measured in one project in December 2026, on runs of 8 or more agents:

| | Agents at once | One agent alone | Length |
| --- | --- | --- | --- |
| Workflows before the plugin (153 runs) | 1.9 | 56% of the time | 44 minutes |
| Swarms that read and research (25 runs) | 7.6 | 8% of the time | 8 minutes |
| Swarms that fix faults (6 runs) | 4.0 | 49% of the time | 35 minutes |

These are medians, and the jobs were not the same, so the lengths are not an exact
speed-up. The fixing swarms made about 2.7 fixes a minute, against 1.2 before, for about
the same tokens per fix. That count includes follow-up fixes that exist only because the
work was split up, so the real gain is smaller. The smallest batch gained almost nothing.

The first full build, with version 0.1, wrote 126 changed lines a minute. Seventeen
builds before the plugin wrote 47 at the median, for about the same tokens per line. One
agent still worked alone for half of that build. The first real build with version 0.2 was as
large: it wrote 160 lines a minute, for less than half the tokens. They were different
jobs. One agent again worked alone for half of the time, because one test that hung kept
the last check waiting, and one very long file kept the others waiting. Version 0.3.0
changes both. In a replay with the recorded answers and times, the change to the check
alone brings that build from 92 to 80 minutes.

The first real run with version 0.3 corrected 58 faults with 66 agents in 45 minutes, and
every test passed at its end. The first full build with it had 39 pieces and 278 agents. It
wrote 34,000 lines in 117 minutes, 293 a minute, and every test passed.

One agent runs your check command. You can also let each builder check its own files
(`piece_check`). Keep that one light: in one of our builds up to 21 of them tested at
once, and the desktop froze.

**It uses your allowance faster,** because more agents run at once. Two large swarms at
a time are the most that the rule allows on one computer: 32 agents that started
together put ours at 96% processor load.

## What must never go wrong

That build of 39 pieces had a review of every piece, five rounds of corrections and tests
that all passed. Then fresh readers went through its critical parts, each with one question
in mind, such as "can both sides be open for writing?". They found 39 more faults, all the
serious ones among them. No single file held the answer, so no review of a file had asked.

An agent that got only the plan of that build wrote such questions in 74 seconds, and
readers who used them found every serious fault. So since version 0.4 a build begins with
them. Everybody who designs, builds, tests or reviews gets the questions, and one reviewer
follows each of them through all files.

On a small job it made no difference. The scripts of 0.3 and 0.4 built the same small
program from the same one-page plan, and both programs passed a hidden test with 14 cases
and 1,500 random runs. The questions made that build a sixth longer.

## How a build is cut

1. One agent reads the plan and writes down what must never go wrong, in two to six
   questions. A step in which nothing can do harm has none.
2. One agent writes the contract: every name, type and signature that the parts share, as
   real stubs. Builders write against it, so they do not wait for each other. It also says
   which files keep each of the questions true, and how.
3. Every file has one builder. All builders work in one folder, and none of them touches
   git, so there is nothing to merge.
4. Each piece is reviewed as soon as it is built, and corrected once.
5. The joins between the pieces are reviewed from several sides at once, one of them for
   each question. Beside that, your check command runs on the pieces in a work tree of
   its own, when it says where the folder goes (`{folder}`). Without that it runs only at
   the end.
6. From eight findings on, one agent puts together those that are the same fault. Then
   every fault goes to the owners of its files, and all owners work at once. A fault with
   several owners is reviewed as a whole.
7. After a check that failed, its causes are corrected first. Then the check runs again
   beside the next round of corrections.
8. At the end one agent commits, the check runs on that commit, and its failures are
   corrected the same way. A check that is cut off keeps what it found.

The agent that corrects a finding tests it first and may reject it, and a second one reads
the result. Until version 0.3 three checkers judged findings about money, data safety and
formats before that. They judged 368 and refused 41, nearly all because the point had been
settled by then, and corrections turned out no better for it.

The script also takes a list of faults in place of a plan, and then skips the build and the
questions.

The script says a run is clean only when nothing is missing: everything was built,
reviewed and committed, and the check passed if there was one. At a usage limit it stops,
and the same session can go on from there later. A run leaves the folders
`<folder>-check` and `<folder>-claims` beside your work tree. Remove them when its branch
is merged.

Claude gives the script its arguments. They are listed at the top of
[swarm-build.js](skills/swarm/swarm-build.js), and [SKILL.md](skills/swarm/SKILL.md)
says how to choose them.

Claude Code runs at most 16 agents of a workflow at once, and fewer on a computer with
fewer than 18 processors (their number less two). The environment variable
`CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS` changes that. On our computer an agent did not
get slower with more of them at work, but its commands did above about 47 agents over all
sessions.

## How wide a run was

Claude looks at this after each swarm and tells you: how many agents worked at once, for
how much of the time one worked alone, and which ones those were. You can ask for it for
any run. By hand, in a clone of this repository:

```
node skills/swarm/width.mjs "<full path of .claude/projects/<project>/<session>/workflows/wf_<id>.json>"
```

## The code

| File | What it holds |
| --- | --- |
| `hooks/swarm.mjs` | The rule and the check. |
| `skills/swarm/SKILL.md` | What Claude reads before it uses a swarm. |
| `skills/swarm/swarm-build.js` | The workflow that builds and fixes. |
| `skills/swarm/read-build.js` | The workflow that has a build read by agents that had no part in it. |
| `skills/swarm/width.mjs` | The width of a finished run, and who worked alone. |
| `agents/` | The two small agent types of these two scripts. |
| `tests/` | Tests of the hook, the two scripts, the width and the agent files. The scripts run with stand-in agents, so they cost no tokens. |

To change it, clone the repository and start Claude Code with
`claude --plugin-dir <folder>`. After an edit, run:

```
claude plugin validate <folder>
node tests/swarm-build.test.cjs
node --test tests/hooks.test.mjs
```

## Licence

MIT. See [LICENSE](LICENSE).
