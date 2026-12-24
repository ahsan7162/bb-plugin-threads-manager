# Thread organizer (bb-plugin-threads-manager)

A replacement for bb's sidebar thread list.

- **Layout:** Pinned, then your custom sections, then everything else grouped
  by **Date** (Today, Yesterday, This week, Older), by **Project** or by
  **Status** (needs you, failed, running, unread, idle). The switch sits at
  the top of the list, beside a **compact rows** toggle that keeps one line
  per thread unless it is running or has agents.
- **Search:** press `/` and type; every word must appear in the title, project
  or branch. Enter opens the first match, Esc clears.
- **What it is doing now:** a running row's second line is its current step
  ("Running npm test"), read every 4 seconds for up to 30 running rows while
  the window shows.
- **Row buttons:** hover a row for Stop (running), Retry (failed) or Snooze,
  then Peek, Archive and bb's menu. In a narrow sidebar Snooze and Archive are
  only in the menu.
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
- **Select several:** click a status icon, Alt-click a row, or press X on a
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
- **Icons:** bb's status kinds on a small tile tinted with the status colour:
  running, planning, waiting on you, failed or done. A finished thread is
  green: full strength until you read it, slightly softer after.
- **At a glance:** under the Date / Project switch, a meter shows each
  status's share of the list, and a line counts threads that need you, failed,
  are running or are unread. Click a count to show only those
  threads; click it again for all. **Next** opens the thread that most needs
  you. Each group header shows its thread count, and a closed group also what
  needs you, failed or runs inside it. Rows that need you or failed are tinted.
  A row's right edge shows a state pill: how long it has run while running
  (blue, 3m), or the local time the state began (01:09, or Nov 15, 01:09 on
  another day) for waiting for input or host (amber), queued, provisioning,
  starting or stopping (gray), error or failed (red) and finished but unread
  (green). Run time counts from the turn's start, also after a reload. An
  idle thread already read shows how long ago it was last active (4m, 3h, 2d,
  5w) instead. Hovering the row swaps these for its buttons. The open thread is outlined with a
  glowing accent bar on its left edge.
- **Agent tree:** unfolded agents hang off their thread as a tree, with a
  tick to each one. Threads that did not start each other are never joined.
- **Provider:** each row, subagent rows included, starts its second line with
  bb's icon for the AI provider it runs on (Claude Code, Codex, Cursor and so
  on). Hover or focus it for the provider, the model ("Opus 5.5", with its id)
  and the reasoning level. A thread's model is the one its latest turn was
  requested with. A subagent's model is read from its Claude Code transcript,
  and its card also names its agent type ("general-purpose agent"). The model
  is read only when you hover.
- **Pull requests:** the PR on the thread's branch (worktree threads only: a
  shared project checkout's branch belongs to no one thread), the PRs it opened with
  `gh pr create`, and the PRs you linked in your messages (a link pasted to
  ask about or review it, or a thread started from a PR), all found in its
  history wherever it runs. PRs it opened come before ones you linked. The row gets a
  line of its own for them: one icon for the newest PR's state (with the
  count when there are several), then the branch that PR was opened from. A dot
  on its corner means an open PR wants a look: red for failing checks, merge
  conflicts or requested changes; amber for unresolved review threads or
  checks still running. Hover for a card listing each PR with its title,
  state, repo and number, lines added and removed, then a line each for
  checks (by count), review and comments. The card shows 3 PRs at a time;
  with more, arrows under them cycle through the rest. A row with no PR shows
  no git icon at all; its branch is in the tooltip of its second line. Click a PR to open it in My PRs
  when the GitHub PR Dashboard plugin is installed and running, otherwise on
  GitHub in the browser. Everything comes from GitHub through your `gh` login
  and refreshes every 2 minutes; without `gh` states show as unknown.
- **Agents:** threads a thread started sit under it, folded. Its row shows a
  pill with how many agents it has and the most urgent state among them
  (needs you, then failed, then running); click it to unfold them along a thin
  rail. Under a parent, a row names its kind with an icon: spawned, fork or
  workflow (shape is kind, colour stays status), and repeats the project only
  when it differs from the parent's. Workflow agents, the hidden threads bb's
  workflows plugin starts, sit under the thread that ran the workflow,
  grouped by workflow name and folded again. **Fold agents / Unfold agents**
  at the top does every row at once (workflow groups stay folded). Opening a
  thread inside a folded row unfolds the rows above it once.
- **Subagents:** Claude Code subagents (its Agent tool) run inside a thread, so
  bb lists them nowhere. They sit under that thread with the agents it started
  and count toward the same pill. Each row has a person icon and "subagent",
  then its label, state (running, done, failed or stopped), steps and run
  time.
- **Subagent page:** clicking a subagent row (or Enter on it) opens its page in
  the main area, at `/plugins/threads-manager/subagent/<thread>/<subagent>`,
  with the thread list still beside it. The page shows the label, state, step
  count, run time and a link to its thread. Below that come the prompt it got,
  its final report once it finishes, then its steps in order, one line each as
  bb's timeline names them ("Ran command …", "Edited file …", "Read file …"),
  with its own messages in between. While it runs the page reads again every 5
  seconds. To see one beside its thread's chat instead, use **Open subagent**
  in the open thread's menu, which opens it in a side-panel tab. Registering
  the page adds a Subagent icon to the navigation rail. Steps, messages and the
  report come from the thread's history. The prompt is not in it: `server.ts`
  reads it, read-only, from the first line of Claude Code's transcript under
  `~/.claude/projects/`, so it is missing for a thread that ran on another
  machine.
- **How subagent state works:** state comes from the task Claude Code opens
  for every subagent, not from the Agent call, which ends as soon as a
  background agent is launched. A
  clock means bb saw it start but has no newer state, for example when the
  thread stopped before it finished. `server.ts` reads each history once, then
  only what is new. It reads only Claude Code rows on screen (in an open group,
  under unfolded rows), so a folded row's pill leaves out the subagents of
  rows inside it until you unfold it. It reads again every 10 seconds only
  while one runs. A foreground subagent shows once its turn ends, because bb
  counts only background ones as running.
- **Motion:** rows and headers glide to a new place (240ms) instead of jumping,
  one highlight follows the pointer from row to row, and the peek card slides
  between rows. New rows fade and rise 4px, 25ms apart. A row whose run ends
  gets one green sweep; "Needs you" pulses. With the OS "reduce motion"
  setting on, only short fades remain.
- **Keys:** `/` search, Up and Down move, Enter opens, Space peeks, X selects,
  Esc clears. From anywhere: Mod+Alt+F searches, Mod+Alt+J opens the next
  thread that needs you (Mod is Cmd on a Mac, Ctrl elsewhere).
- **Sections:** the folder button creates one. Hover a section header to start a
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
