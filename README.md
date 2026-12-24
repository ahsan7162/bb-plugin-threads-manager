# Thread organizer (bb-plugin-threads-manager)

A replacement for bb's sidebar thread list.

- **Layout:** Pinned, then your custom sections, then everything else grouped
  by **Date** (Today, Yesterday, This week, Older), by **Project** or by
  **Status** (needs you, failed, running, unread, idle). The switch sits at
  the top of the list. The button beside it holds the rest: **Compact rows**
  (one line per thread unless it is running or has agents), **Fold / Unfold
  agents** and **New section**.
- **Search:** press `/` and type; every word must appear in the title, project
  or branch. Enter opens the first match, Esc clears.
- **What it is doing now:** a running row's second line is its current step
  ("Running npm test"), read every 4 seconds for up to 30 running rows while
  the window shows.
- **Row buttons:** hover a row for three buttons in place of its time: Stop
  (running), Retry (failed), Wake (snoozed) or Archive, then Peek and bb's menu,
  which has Snooze and the rest. The title makes room for them.
- **Peek and reply:** the eye button, or Space on a focused row, opens a card
  beside the list with the thread's last reply, its live step and its pull
  requests, and a box to answer from. The thread you have open stays open. A
  reply to a running thread is queued until its turn ends. An unsent reply is
  kept until the page reloads. A thread waiting on a question or approval has
  to be opened to answer it.
- **Snooze:** put a thread away for an hour, until tomorrow or Monday at 09:00,
  or until it has news. It waits in **Snoozed** at the bottom and returns by
  itself; any news brings it back early. Snoozes are kept on the bb server, so
  every device sees them. Agents go away with their thread and have no snooze
  of their own, and a thread can't be snoozed while it, or an agent under it,
  needs you.
- **Select several:** click a thread's avatar (it turns over to a checkbox), Alt-click a row, or press X on a
  focused one; Shift-click takes the range. The bar at the bottom marks them
  read, snoozes or archives them, and bb's right-click menu acts on all.
- **Drag:** drop a row on a section, on Pinned (also to reorder), or on the
  groups below to take it out. Mouse only; Esc cancels. Dragging out of the
  sidebar still opens bb's split view.
- **Dates** use each thread's last activity (`latestAttentionAt`). Running
  threads count as today. "This week" is the last 7 days, not the calendar week.
- **Under each title:** where the thread runs. That is the bb project name, or
  for a thread started in a folder holding many repos (a checkout with no
  branch), the repo the agent worked in. `server.ts` works that out from the
  thread's last 300 tool calls; edits count more than reads.
- **Avatars:** each row has one: the logo of the AI provider it runs on, with
  the thread's state as a ring around it. Every state moves in its own way and
  most have a mark on the corner, so none is told by colour alone. Running: an
  arc goes round. Needs you: an amber ring that knocks every few seconds, "?".
  Failed: a broken red ring that shook once, a cross. Finished and unread: a
  full green ring with a check, and sparks if it ended in front of you.
  Planning: violet dashes. Queued: dots. Read and idle: no ring. A subagent has
  a person for a logo, a workflow its own icon.
- **At a glance:** under the switch, a chip counts the threads that need you,
  failed, are running or are unread. Click one to show only those threads;
  click it again for all. **Next** opens the thread that most needs you. Each
  group header shows its thread count, and a closed group also what needs you,
  failed or runs inside it. Rows that need you or failed are tinted. A row's
  right edge shows how long it has run while running (3m), or the local time the
  state began (01:09, or Nov 15, 01:09 on another day) on a tinted pill for
  waiting for input or host (amber), queued, provisioning, starting or stopping
  (gray), error or failed (red) and finished but unread (green). Run time counts
  from the turn's start, also after a reload. An idle thread already read shows
  how long ago it was last active (4m, 3h, 2d, 5w) instead. The open thread is
  outlined with a glowing accent bar on its left edge.
- **Agent tree:** unfolded agents hang off their thread as a tree, with a
  tick to each one. Threads that did not start each other are never joined.
- **Agent card:** hover an avatar, or Tab to it, for a card beside the list: the
  whole title, the state and since when, the current step while it runs, the
  provider, the model ("Opus 5.5", with its id), a meter of how much effort it
  thinks with among the levels that provider has, and the project and branch. A
  thread's model is the one its latest turn was requested with. A subagent's
  model is read from its Claude Code transcript, and its card also names its
  agent type ("general-purpose agent"). The model is read only when you hover.
  No card opens while rows are selected or the peek card is there.
- **Pull requests:** the PR on the thread's branch (worktree threads only: a
  shared project checkout's branch belongs to no one thread), the PRs it opened with
  `gh pr create`, and the PRs you linked in your messages (a link pasted to
  ask about or review it, or a thread started from a PR), all found in its
  history wherever it runs. PRs it opened come before ones you linked. The row gets a
  line of its own for them: the PR's number in its state's colour, then where it
  stands in a few words: what stops it (merge conflicts, "3 checks failing",
  changes requested), else what it waits for (checks running, comments to
  resolve, a review), else that it is approved. With several PRs that is the one
  furthest from done, and "+2" counts the others. Hover for a card with its
  title, repo and branch, the same verdict, a track from checks (a ring split by
  passed, failed and running) through review and comments to the merge, and a bar
  of lines added and removed. Several PRs have a chip each at the top to switch
  between them. A row with no PR shows no git icon at all; its branch is in the
  tooltip of its second line. Click a PR to open it in My PRs
  when the GitHub PR Dashboard plugin is installed and running, otherwise on
  GitHub in the browser. Everything comes from GitHub through your `gh` login
  and refreshes every 2 minutes; without `gh` states show as unknown.
- **Agents:** threads a thread started sit under it, folded. Its row shows a
  bead per agent (four at most, then the number says the rest), coloured by
  state with the most urgent first: needs you, failed, running, done. Click them
  to unfold the agents along a thin rail. Under a parent, a row names its kind in
  words, spawned or fork, and repeats the project only when it differs from the
  parent's. Workflow agents, the hidden threads bb's workflows plugin starts, sit
  under the thread that ran the workflow, grouped by workflow name and folded
  again. **Fold / Unfold agents** in the view options does every row at once
  (workflow groups stay folded). Opening a thread inside a folded row unfolds the
  rows above it once.
- **Subagents:** Claude Code subagents (its Agent tool) run inside a thread, so
  bb lists them nowhere. They sit under that thread with the agents it started
  and count toward the same beads. Each row has its label, state (running, done,
  failed or stopped), steps and run time.
- **Subagent page:** clicking a subagent row (or Enter on it) opens its page
  in the main area, at
  `/plugins/threads-manager/subagent/<thread>/<subagent>`, with the thread
  list still beside it. On top is a card with its avatar in the colour of its
  state, run time, step count, model and a link to its thread; while it runs,
  also what it does now. Under that is a strip with one bar per step, coloured
  by kind (shell commands, code changes, files read, images, tool calls,
  failures) and as tall as the step took. Point at a bar to read it, click it
  to go to that step, or click a kind to see only those. Then come its
  **Report** (shown first once there is one), the **Files** it changed, its
  **Steps** and its **Prompt**. While it runs the page reads again every 5
  seconds, and a report that comes in marks its tab with a dot instead of
  moving you. To see one beside its thread's chat instead, open **Subagents**
  from the panel's **+** menu, or use **Open subagent** in the open thread's
  menu, which opens it in a side-panel tab. Registering the page adds a
  Subagent icon to the navigation rail. Steps, messages and the report come
  from the thread's history. The prompt is not in it: `server.ts` reads it,
  read-only, from Claude Code's transcript under `~/.claude/projects/`, so it
  is missing for a thread that ran on another machine.
- **Report, prompt and files:** each opens into its parts. On top is what it
  comes down to, then a tile per part, coloured by what it is about (tasks,
  checks, files, images, decisions for you), with how much is in it; click one
  to jump there. The parts are the text's own headings, or its bold lines or
  "Label:" lines when it has none, and nothing is left out. A list item whose
  first, bold words say "done", "partial" or "skipped" gets that mark, and the
  marks add up in a bar on top; it is never guessed from the rest of the text.
  Images the report names show under it when the subagent looked at them.
  **Copy** takes the whole report or prompt as it was written.

  **Files** has every file the subagent edited, with its lines in and out and
  all its diffs together. Files that a shell command wrote are not among them,
  because bb stores no diff for those.
- **Subagent steps:** they read as a timeline. Each message the subagent wrote
  opens a stretch, with the steps it then took and their times. The bar on top
  stays in view: pick one or more kinds (shell commands, code changes, files
  read, images, tool calls, messages), narrow them to the ones that failed or
  took over 10 seconds, or find a word. The strip dims what is filtered out. A
  command is named by what the subagent said it was for, with the command
  small under it (without a leading `cd … &&`). Click any long step for the
  whole of it (up to 2,000 characters). A stretch of more than seven steps
  opens folded to its last five.

  An edit shows its diff and an image it looked at shows as a thumbnail (click
  it to enlarge). Each is read on its own once it stays on screen, so folded
  and filtered-out steps cost nothing. An image is the one the subagent saw,
  from the same transcript as the prompt, also when its file has changed or is
  gone. On another machine it is read from the file as it is now: one saved
  again since says "Changed since". Claude Code's edits don't record where in
  the file they were, so only new files have line numbers.

  Click a command to read it with one part per line, coloured as code, and
  what it printed (the last 20,000 characters); one that failed is already
  open, at the end of its output, with its exit code. A tool call opens the
  same way, to what it was given and what it answered. What a command was for
  comes from the same transcript as the prompt, so on another machine only the
  command shows.
- **How subagent state works:** state comes from the task Claude Code opens
  for every subagent, not from the Agent call, which ends as soon as a
  background agent is launched. A
  clock means bb saw it start but has no newer state, for example when the
  thread stopped before it finished. `server.ts` reads each history once, then
  only what is new. It reads only Claude Code rows on screen (in an open group,
  under unfolded rows), so a folded row's beads leave out the subagents of
  rows inside it until you unfold it. It reads again every 10 seconds only
  while one runs. A foreground subagent shows once its turn ends, because bb
  counts only background ones as running.
- **Motion:** avatars swell as the pointer comes near and nod when it is on
  their row; a highlight springs from row to row with a light under the pointer.
  Rows and headers glide to a new place (340ms) instead of jumping, new rows rise
  one after another, a new step slides in with one band of light, and cards grow
  out of their row line by line. Only live states loop: running, planning, needs
  you, checks still running. With the OS "reduce motion" setting on, nothing
  loops and only short fades remain. The keyframes are in `fx.css`, which bb adds
  to the stylesheet as it is (Tailwind doesn't read it).
- **Keys:** `/` search, Up and Down move, Enter opens, Space peeks, X selects,
  Esc clears. From anywhere: Mod+Alt+F searches, Mod+Alt+J opens the next
  thread that needs you (Mod is Cmd on a Mac, Ctrl elsewhere).
- **Sections:** **New section** in the view options creates one. Hover a section header to start a
  thread in it, rename it or delete it (click twice; its threads stay). A
  thread's menu has **Move to section**.

## Develop

```sh
npm install --include=dev
npm test           # organize.ts: grouping, snooze, search, drag targets, agent tree, subagents, repo detection
npm run typecheck
bb plugin build && bb plugin reload threads-manager
```

bb serves the app from `dist/` as it is on disk, so a build alone already
changes what a new window loads: always reload straight after it.

To switch back to bb's built-in list:
`bb settings ui set sidebar.threadListProvider thread-list/thread-list`, or use
Settings → Appearance → Sidebar.
