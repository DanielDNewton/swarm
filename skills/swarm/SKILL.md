---
name: swarm
description: How to decide whether a task gets a swarm, and how to run one. A swarm cuts work into many small pieces that start together, so far more agents work at once. The session decides for each task whether it helps. Use before writing or starting any workflow.
user-invocable: false
---

# Swarm

## Deciding

Decide before you write the script. Do not ask the user; tell them in one line what you chose and why. If the user asks for a swarm in a task, or asks for none, that settles it for that task. This is not a reason to start a workflow: the usual rules on when to use one still hold.

Count the single pieces first, before you group them. A piece is one fault, one file to write, one page or one question, and for reading one file or small area. 40 faults in eight groups of files are 40 pieces, not eight. That number decides, and not the number of agents that you had in mind.

From about 15 pieces on, use a swarm, with an agent for each piece or for two or three that share a file:
- reading, checking, auditing or research that splits by file or area;
- a batch of separate faults;
- a plan step across many files.

With fewer pieces, still cut a part again when it would keep one agent at work while the others wait: the longest reading, or the checks of one reader's findings.

Do not use a swarm, whatever the count, when:
- all pieces go through one server, machine, browser or connection;
- each has to wait for the one before (a merge, a deploy, a rollout);
- they are one change that runs through many files, which stays one long chain;
- one agent does all of them in a few minutes.

A task can be mixed: swarm the reading, and fix the few results the usual way. The script says the choice in one comment line, `// swarm: <how the pieces are split, and what the widest step waits for>` or `// swarm: no, <number of single pieces> pieces, <why it does not help here>`. A hook refuses a script with neither, a "no" without the number, and a "no" to 15 pieces or more that names none of the reasons above, low usage or the user's own word.

Run at most two large swarms at a time on one computer, all sessions counted.

## What makes a build slow

More agents alone change nothing. In the usual build, one agent works alone for much of the time, because a builder waits for the tasks it uses, separate branches have to be merged, and one agent reviews or corrects the whole step. So the cut has to change.

## What the build script does

`${CLAUDE_PLUGIN_ROOT}/skills/swarm/swarm-build.js` does all of it:

1. **What must never go wrong comes first.** One agent reads the plan as the person who has to live with the result, and writes two to six questions: at most one side may write, a change arrives once and in order, a check that reports success has looked, the way back still works. That takes a minute or two. The contract has to answer them, builders and reviewers have them, and in the joined review one reviewer follows each of them through all pieces. A step in which nothing can do harm has none.
2. **Then the contract.** One agent writes every name, type, signature and stated behaviour that the parts share, as real stubs, makes the small edits to shared files itself, cuts the step into pieces and commits. Builders then write against the contract, so they do not wait for each other. It also reads how the check will run the tests (machine, user, time limits) and tells the writers of the tests. A file that would get longer than about 700 lines becomes several pieces, because the joins wait for the slowest builder.
3. **Every file has one builder.** The step is cut by file, not by plan task, and tests are pieces of their own. All builders work in one folder and none of them touches git, so there is no merge.
4. **Each piece is reviewed the moment it is built, corrected once, and that is reviewed once.** What is left goes to the joined rounds, so no piece holds up the others.
5. **The joins are reviewed from several sides at once,** with one reviewer for each question of point 1. Beside that, the check runs on the committed pieces in a work tree of its own, and the record files are written. When the check does not pass, its causes are corrected in the second round. Then the work is committed, and the check runs again beside the round after it. So the last check, the only one for which everybody waits, finds less.
6. **Every fault goes to the owners of its files, all at once.** From eight findings on, one agent first puts together what is the same fault. Then the script gives every file exactly one owner and cuts faults that overlap in a chain into short lists. A fault with files in several hands is reviewed as a whole when its last owner is done. If nobody corrected it, it goes back whole to one owner. There are three such rounds, and up to two more for what the writer of the records or a check beside the work still asks of the code.
7. **The check runs again on the finished work,** and its causes go the same way. A check that is cut off keeps what it found, and a test that never ends is a fault like any other.

No finding has separate checkers. Its fixer tests it before changing anything and may reject it, and a reviewer reads every correction and every rejection, also for something that was right before. Over eleven runs three checkers had voted on 368 faults and refused 41, nearly all because the point was settled by then, which the fixer sees as well. After corrections with checkers reviewers found 28 new faults in 220, without them 28 in 224.

## Running it

1. Check that no other session works on the repo. Make one work tree on a new branch at the base commit.
2. Start it with `scriptPath` and `args`:
   ```
   Workflow({ scriptPath: "${CLAUDE_PLUGIN_ROOT}/skills/swarm/swarm-build.js", args: {
     id: "05", plan: "<path>", folder: "<work tree>", branch: "<branch>", base: "<commit the folder stands at>",
     model: "opus", light_model: "sonnet",
     records: ["docs/", "<registers, counts, change logs>"], tests: ["test/"],
     generated: ["<files that a command writes>"], generate: "<that command>",
     check: "<the command, with {folder} where it takes the folder, and how to choose the test files>",
     rule_files: ["<the project's CLAUDE.md or other rules, full paths>"],
     decisions: "<a file for decisions that come during the run>",
     repo: "<one line>", rules: "<project rules that bear on the step>", notes: "<decisions newer than the plan>" } })
   ```
   - `records`: always give it. These are the files that nearly every change asks a line of. One writer at a time puts the requests in, beside the work on the code.
   - `tests`: always give it, so that the review of the tests is split and a test is corrected when its code stands.
   - `check`: always give it for code. Builders and fixers run nothing, so without it a run can end with code that does not build. Give the type check, the lint and the tests that cover the change, not the whole suite. Write `{folder}` in place of the work tree's path: only then does it run early, beside the others, in a new work tree at `<folder>-check`. That tree has no installed packages, so say how the check gets them. Let it print each result as soon as it has it, and give each test a time limit of its own: one test that hung once hid the results of seventeen others for a quarter of an hour. Say also on which machine and as which user it runs.
   - `rule_files`: always give it. The agents then start with about 7,000 tokens in place of the full text of every rules file, memory and tool list, and those that write or judge code read these files first. The agents that commit, run the check and join findings do not read them: put what the check has to respect into `check`. Without it they start the usual way.
   - `generated` and `generate`: files that a command writes, and the command.
   - `decisions`: write a decision that comes during the run into this file, not into the plan. The owners of the files carry it out in the next round. One that comes after the last round stands in `still_open`: give it back as `findings`.
   - `piece_check`: a command with which one builder checks its own files alone. Give it when it takes seconds: all builders may run it at the same moment, and a limit in words does not hold, because they do not know of each other.
   - `critical: true`: only when every file of the step is money, data safety or a format. Otherwise the contract marks the single pieces, and a single entry of `findings` can carry `critical: true`, which warns its fixer.
3. Run independent plan steps at the same time, each as its own workflow with its own folder and branch. Steps that change the same files are one step: put them in one run, where the contract settles the shared files. Merge the branches of separate runs one after another.
4. Run the project's whole test suite once, after the run. Give the failures back to the script as `findings`, with `base` at the current commit: it skips the build, and all owners correct them at once. A batch of faults that comes from elsewhere goes the same way, and needs no `plan`. Each finding is `{ severity, file, also_files, problem, evidence, fix, critical }`.
5. When the branch is merged, remove `<folder>-check` with `git worktree remove`, and delete `<folder>-claims`.

`clean: true` means built, reviewed and committed, and with `check` also that the check passed on the commit in `head`. When it is false, `not_built`, `still_open`, `not_reviewed`, `checked`, `files_changed_without_owner` and `files_not_committed` say why. `to_decide` holds questions for a person: two findings asked for opposite things and the plan did not decide.

If a run stops, at a usage limit too, `stopped_on` says so. After the reset, in the same session, make the same call with `resumeFromRunId` and the script path that the first start returned: finished agents answer from the record, and the folder keeps every file. When only the last commit failed, `go_on` says to commit by hand, because a resumed run would repeat the recorded answer.

## Having a build read

`${CLAUDE_PLUGIN_ROOT}/skills/swarm/read-build.js` has a finished or stopped build read by agents that had no part in it: one reader for each part, or for a view across several parts. A fresh agent then tries to refute each finding. They only read. Use it after a build that was stopped, because its reviews are missing although its tests may pass; before something critical is used for the first time, also when the run ended well and every test passes; and to see how good a build was.

The best views are questions about what must never go wrong. A run of `swarm-build.js` returns its own: give them as `questions`, with the critical files as `files`, in place of `pieces` or beside them. Two parts that separate runs built from one plan need a view of their own: do they understand each other?

```
Workflow({ scriptPath: "${CLAUDE_PLUGIN_ROOT}/skills/swarm/read-build.js", args: {
  folder: "<a copy of the work tree at that commit, so that nobody changes it>", head: "<commit>", base: "<where the build began>",
  repo: "<one line>", plan: ["<paths>"], rules: "<rules that bear on it>", rule_files: ["<paths>"], known: ["<what is known already>"],
  pieces: [{ id: "restore", title: "<one line>", files: ["bin/restore"], critical: true },
           { id: "copies", title: "<the view>", look: "<what to follow across the files>", files: ["bin/copy", "..."], critical: true }] } })
```
A piece can carry `earlier`: findings of a reviewer whose correction was cut off. The answer holds `findings` in the form that `swarm-build.js` takes. Do not leave out the views across several parts: in the first use they found 28 of 40 confirmed faults. Two sets of readers of one build shared only half of what they found, so one reading finds the serious faults and not all of them.

## Other workflows cut as a swarm

Split an audit, research or a review as finely as its work allows.

Look first for what the agents share. When they all send requests to one server or run jobs on one machine, more of them make it slower and give false faults. Then one agent for each server sends the requests in turn and saves the answers. The width goes to the readers of those answers, one for each small area, and to the fixes, which start as soon as a fault is confirmed.

Six things that every such script does:
- It gives each agent a scratch folder of its own, named after its job. All agents of a session share one scratchpad. In one build twelve agents wrote a helper script with the same name there, and one ran another's edits. `swarm-build.js` names the folder by itself.
- It lets no agent wait for another one. A builder once looked every ten seconds for ten minutes whether a neighbour's files were there, and everybody else then waited for it. What an agent takes from others stands in the contract or in its task.
- It puts the same finding together before anybody works on it. In one build, 122 findings of the joined review were about 50 faults.
- It asks each reviewer for the number of findings beside the list, and asks again when the list is shorter. A reader with ten findings once handed in an empty list.
- It stops when agents fail in a row. At a usage limit, more agents only fail too.
- It tells each agent to stop only what it started, by process number, and never processes by name. An agent once ended every Node program on the computer to stop a script of its own.

What `parallel()` hands back is a copy: a Map or a Set in it comes back empty. A dry run with stand-in agents has to copy in the same way.

When the user wants a running workflow moved to a swarm, keep its finished answers and what its agents have found so far, stop it, and start the finer run from that. Do not wait for it to end.

## What a swarm does not change

The project's own rules, the user's choice of models, one server or one merge at a time, and every step that needs the user's go-ahead. Use agents, not extra sessions: two sessions on one repo can fix the same findings twice.

## After each run

Tell the user in one line what the split gave, from the run's record (`workflows/wf_*.json` in the session's folder):

```
node "${CLAUDE_PLUGIN_ROOT}/skills/swarm/width.mjs" <wf_*.json>
```

The line names the agents that were alone longest. When that was much of the time, or when the agents are many times the files, correct the cut.
