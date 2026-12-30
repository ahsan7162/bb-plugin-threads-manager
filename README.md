# Thread organizer (bb-plugin-threads-manager)

A replacement for bb's sidebar thread list, with a daily report on what your
agents did.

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
- **Daily report:** one page on what the agents did **Today** (live, worked out
  again every 30 seconds while it shows), **Yesterday** or over the last **30
  days**, at `/plugins/threads-manager/report`, `/report/yesterday` and
  `/report/month`. For today and yesterday, on top are the first three things
  that wait on you now (questions and approvals, then failed threads, then PRs
  to fix, reply to or merge), then the rest of them; clear the last one while
  the page is open and a few sparks fly. Under that, a tile each for runs, the
  time agents ran, new tokens and threads created: the first three lead to the
  projects, sorted by that number. The **strip** has a capsule per run from its
  start to its end, coloured by how it ended, with runs side by side over each
  other; it covers the waits and silent hours that the run's time leaves out. Point
  at one and that thread's other runs light up with it, click it to
  open the thread, point between them for how many agents ran at that time, and
  press a chip to see only the failed ones, say. Then what the new tokens were;
  PRs opened and merged, failed runs and finished threads you have not read, with
  a chip per kind; questions that closed without your answer, if any; runs, time
  and new tokens by project (each opens into its threads), and runs and new
  tokens by model. Press a column's head to sort by it: the rows glide to their
  new places. Every thread and PR line opens it, and its avatar shows its card. From midnight on, a
  line in the thread list says yesterday's report is ready, until you open it; a
  day without a run gets no line. Registering the page adds a Daily report icon
  to the navigation rail.

  **30 days** has a tile each for runs, time, new tokens and merged PRs, with how
  the last 7 full days compare with the 7 before. Press one and the bars, one per
  day, show it (failed runs in red), and the lists below go by it. A bubble says
  what the bar under the pointer stands for. Click a bar, drag across them, or
  walk with the arrow keys, for a day's small report: its numbers, threads and
  PRs. A project's chip shows its part in every bar. **What to improve** names at
  most three things, each leading to the day, thread or PR it is about, by fixed
  rules in `hintsOf` (`organize.ts`): failed runs (5% or more), threads
  picked up again after their cache was gone (5% of new tokens or more), time
  spent waiting for you (an hour and 5% or more), one thread that took 20% of the
  new tokens or more, and PRs open for over a week. Under that are the month's
  projects and models.

  The report calls no model. Today and yesterday are worked out from bb's thread
  history when the page opens. Of each finished day `server.ts` keeps one record
  (`day:<date>` in the plugin's storage, about 1 KB): numbers, project and model
  names and thread ids, no titles, prompts or replies. The thread list has
  yesterday kept every morning; days that are missing are filled in, in one pass
  over the history, when you open the 30 days. A record is deleted after 30 days,
  also when bb was closed that day: the next start or fill does it. So the month
  still counts a thread you delete later, but not one deleted before its day was
  kept. PRs are not in the records: their dates come from GitHub each time. The
  only other thing stored is the start of the last day whose report you opened,
  for the line in the list.
- **Turning the report off:** the **Daily report** switch in this plugin's
  settings (or `bb plugin config threads-manager set dailyReport false`). Off, the
  morning line goes at once, the page says it is off, and no more days are saved;
  saved ones are still deleted after 30 days. bb takes in a page's icon only when
  it loads, so a message offers to reload for the icon to follow. On again, the
  days in between are filled in from bb's history, as far as the threads and
  Claude Code's transcripts are still there.
- **How the report counts:** a day is midnight to midnight in your local time.
  A run counts on the day it began, and its time and tokens are split at
  midnight. Time adds up over agents that ran side by side, without the time a
  run waited for your answer and without any stretch of over an hour in which the
  model sent nothing: a run in a closed laptop only retries. (That leaves out a
  single command that runs so long, too; it needs the transcript, so it holds for
  Claude Code on this machine.) Archived, hidden and child threads count; a
  deleted thread does not, because bb no longer has it. A PR counts when a
  thread opened it or it is on a worktree thread's branch, not when you only
  linked it.

  **New tokens** are input, cache writes and output; cache reads are shown
  apart, because they are nearly all of the total. bb keeps only a thread's
  newest token count, and Claude Code's starts at zero again whenever its
  process does and leaves subagents out. So for Claude Code the report adds up
  the messages in its transcripts under `~/.claude/projects/`, read-only,
  subagents included. Other agents, and threads on another machine, count by
  what bb's total grew; where bb has nothing to compare it with, the page says
  "unknown". A thread counts as picked up again when a message comes over an hour
  after the one before (how long Claude keeps its cache) and most of its history,
  at least 30,000 tokens, had to be written to the cache again. bb does not record permissions that were granted automatically, so
  the report cannot list those.
- **Motion:** avatars swell as the pointer comes near and nod when it is on
  their row; a highlight springs from row to row with a light under the pointer.
  Rows and headers glide to a new place (340ms) instead of jumping, new rows rise
  one after another, a new step slides in with one band of light, and cards grow
  out of their row line by line. The report's numbers roll to a new value, and
  its pages and days come in from the side they lie on. Only live states loop: running, planning, needs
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
npm test           # organize.ts: grouping, snooze, search, drag targets, agent tree, subagents, repo detection, the daily report
npm run typecheck
bb plugin build && bb plugin reload threads-manager
```

bb serves the app from `dist/` as it is on disk, so a build alone already
changes what a new window loads: always reload straight after it.

To switch back to bb's built-in list:
`bb settings ui set sidebar.threadListProvider thread-list/thread-list`, or use
Settings → Appearance → Sidebar.
