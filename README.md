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

Sessions that were already open load it after `/reload-plugins`. It requires Node.js
on the path, and a Claude Code version that has the Workflow tool. It was built and
used on Claude Code 2.1.354, in VS Code on Windows. Other versions and systems are not
tested. It sends nothing over the network.

## What it does

There is no command and no switch. The plugin adds three things:

- **A rule at the start of each session.** Before Claude writes a workflow, it decides
  whether a swarm helps.
- **A check on each workflow.** A script starts only when it states the decision, in one
  line: `// swarm: <how the work is split>` or `// swarm: no, <reason>`. That line is
  shown to you, and Claude is told to say it in the chat. The check makes sure that a
  choice was made, not that it was a good one.
- **A build script,** `swarm-build.js`, that Claude uses for builds and for batches of
  fixes.

To overrule Claude, say so in the task: "use a swarm for this", or "no swarm". The
plugin does not make Claude start workflows more often.

## When a swarm helps

It helps when about 15 or more parts do not wait for each other. Extra agents in other
work only wait.

| Work | Swarm? |
| --- | --- |
| Reading, checking or research that splits by area | Yes |
| A large batch of separate faults | Yes |
| A plan step across many files | Yes, but not measured yet |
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

**It uses your allowance faster,** because more agents run at once. Two large swarms at
a time are the most that the rule allows on one computer: 32 agents that started
together put ours at 96% processor load.

## How a build is cut

1. One agent writes the contract: every name, type and signature that the parts share, as
   real stubs. Builders write against it, so they do not wait for each other.
2. Every file has one builder. All builders work in one folder, and none of them touches
   git, so there is nothing to merge.
3. Each piece is reviewed and fixed as soon as it is built.
4. The joins between the pieces are reviewed from several sides at once, and the fixes
   run at once, one fixer for each group of files.
5. One agent commits. If you gave a check command, one agent runs it on that commit, its
   failures are fixed, and it runs again, three times at most.

The script also takes a list of faults in place of a plan, and then skips the build. It
says a run is clean only when nothing is missing: everything was built, reviewed and
committed, and the check passed if there was one.

Claude gives the script its arguments. They are listed at the top of
[swarm-build.js](skills/swarm/swarm-build.js), and [SKILL.md](skills/swarm/SKILL.md)
says how to choose them.

## How wide a run was

```
node skills/swarm/width.mjs ~/.claude/projects/<project>/<session id>/workflows/wf_<id>.json
```

This prints how many agents worked at once, and for how much of the time one worked
alone.

## The code

| File | What it holds |
| --- | --- |
| `hooks/swarm.mjs` | The rule and the check. |
| `skills/swarm/SKILL.md` | What Claude reads before it uses a swarm. |
| `skills/swarm/swarm-build.js` | The workflow that builds and fixes. |
| `skills/swarm/width.mjs` | The width of a finished run. |
| `tests/` | Tests of all of these. The build script runs with stand-in agents, so they cost no tokens. |

To change it, clone the repository and start Claude Code with
`claude --plugin-dir <folder>`. After an edit, run:

```
claude plugin validate <folder>
node tests/swarm-build.test.cjs
node --test tests/hooks.test.mjs
```

## Licence

MIT. See [LICENSE](LICENSE).
