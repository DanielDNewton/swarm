---
name: swarm
description: How to decide whether a task gets a swarm, and how to run one. A swarm cuts work into many small pieces that start together, so far more agents work at once. The session decides for each task whether it helps. Use before writing or starting any workflow.
user-invocable: false
---

# Swarm

## Deciding

Decide before you write the script. Do not ask the user; tell them in one line what you chose and why. If the user asks for a swarm in a task, or asks for none, that settles it for that task. This is not a reason to start a workflow: the usual rules on when to use one still hold.

Look first at how many parts could start in the first minute. That number decides it, not the size of the task.

Use a swarm when about 15 or more parts do not wait for each other:
- reading, checking, auditing or research that splits by area;
- a large batch of separate faults (about 25 or more);
- a plan step across many files.

Do not use it for:
- a handful of fixes;
- one change that runs through many files, which stays one long chain;
- work in a fixed order (a merge, a deploy, a rollout);
- agents that all send requests to one server or run jobs on one machine.

A task can be mixed: swarm the reading, and fix the few results the usual way. The script says the choice in one comment line, `// swarm: <how it is split, and what the widest step waits for>` or `// swarm: no, <why it does not help here>`. A hook refuses a script with neither.

Run at most two large swarms at a time on one computer, all sessions counted.

## What makes a build slow

More agents alone change nothing. In the usual build, one agent works alone for much of the time, although 16 can run at once, because a builder waits for the tasks it uses, separate branches have to be merged, and one agent reviews the whole step. So the cut has to change.

## How a build is cut

`${CLAUDE_PLUGIN_ROOT}/skills/swarm/swarm-build.js` does all of it:

1. **The contract comes first.** One agent writes every name, type, signature and stated behaviour that the parts share, as real stubs, makes the small edits to shared files itself, and commits. Builders then write against the contract, so they do not wait for each other.
2. **Every file has one builder.** The step is cut by file, not by plan task, and the tests are pieces of their own, written at the same time as the code. All builders work in one folder and none of them touches git, so there is no merge. If the cut gives a file to two pieces, the script makes them one.
3. **Each piece goes on alone.** It is reviewed, checked and fixed the moment it is built, whatever the others are doing.
4. **The joins are reviewed from several sides at once,** and the fixes run at once, one fixer per group of files.
5. **The check comes last.** One agent runs the check command on the committed work, its failures are fixed in all files at once, and it runs again, three times at most.

## Running it

1. Check that no other session works on the repo. Make one work tree on a new branch at the base commit.
2. Start it with `scriptPath` and `args`:
   ```
   Workflow({ scriptPath: "${CLAUDE_PLUGIN_ROOT}/skills/swarm/swarm-build.js", args: {
     id: "05", plan: "<path>", folder: "<work tree>", branch: "<branch>", base: "<commit the folder stands at>",
     model: "opus", light_model: "sonnet",
     records: ["docs/", "<registers, counts, change logs>"], tests: ["test/"],
     check: "<the command for type check, lint and named test files, and how to choose those files>",
     repo: "<one line>", rules: "<project rules that bear on the step>", notes: "<decisions newer than the plan>" } })
   ```
   - `records`: always give it. These are the files that nearly every change asks a line of. One writer at a time puts the requests in, beside the work on the code.
   - `tests`: always give it. An older test that a change makes wrong is then corrected once, when the code is final, several files to one fixer.
   - `check`: always give it for code. Builders and fixers run nothing, so without it a run can end with code that does not build. Give the type check, the lint and the tests that cover the change, not the whole suite. Tests of time or load are left to the whole suite, and `left_out` names them.
   - `critical: true`: only when every file of the step is money, data safety or a format, because it puts three checkers on every low finding. Otherwise the contract marks the single pieces, and a single entry of `findings` can carry `critical: true`.
3. Run independent plan steps at the same time, each as its own workflow with its own folder and branch. The limit of 16 agents is per workflow. Steps that change the same files are one step: put them in one run, where the contract settles the shared files. Merge the branches of separate runs one after another.
4. Run the project's whole test suite once, after the run. Give the failures back to the script as `findings`, with `base` at the current commit: it skips the build and fixes all groups of files at once. Each finding is `{ severity, file, also_files, problem, evidence, fix, critical }`.
   A single fault that changes more than about eight files is one long chain of fixer and reviewer, and the rest of the run waits for it before the check. Give it a run, folder and branch of its own when its files are not the others'.
5. If a run stops, start it again with `resumeFromRunId`. The folder holds the work of every piece, and a new builder goes on from what is in its files.

`clean: true` means built, reviewed and committed, and with `check` also that the check passed on the commit in `head`. `checked` says `passed`, `failed`, `not run` or `not asked for`, and `checks` holds the printed end of each run. When `clean` is false, `not_built`, `still_open`, `not_reviewed`, `files_changed_without_owner` and `files_not_committed` say why.

## Other workflows cut as a swarm

Split an audit, research or a review as finely as its work allows.

Look first for what the agents share. When they all send requests to one server or run jobs on one machine, more of them make it slower and give false faults. Then one agent for each server sends the requests in turn and saves the answers. The width goes to the readers of those answers, one for each small area, and to the fixes, which start as soon as a fault is confirmed.

When the user wants a running workflow moved to a swarm, keep its finished answers and what its agents have found so far, stop it, and start the finer run from that. Do not wait for it to end.

## What a swarm does not change

The project's own rules, the user's choice of models, one server or one merge at a time, and every step that needs the user's go-ahead. Use agents, not extra sessions: two sessions on one repo can fix the same findings twice.

## After each run

Tell the user in one line what the split gave, from the run's record (`workflows/wf_*.json` in the session's folder):

```
node "${CLAUDE_PLUGIN_ROOT}/skills/swarm/width.mjs" <wf_*.json>
```

If one agent was alone for much of the time, or the agents are many times the files, find out why and correct the cut.
