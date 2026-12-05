Replaces bb's sidebar thread list so you can tell at a glance which threads need you, which are still running, and which pull requests they belong to.

## What you get

- **Layout:** Pinned threads first, then your own sections, then everything else by **Date** (Today, Yesterday, This week, Older) or by **Project**. Create, rename and delete sections from the list; a thread's menu has **Move to section**.
- **Status at a glance:** a line at the top counts threads that need you, failed, are running or are unread. Click a count to show only those threads.
- **A state pill on every row:** run time while a thread works, counting each second; the local time a thread started waiting for input or for its machine; queued, starting, provisioning or stopping; error; or finished and not read yet. Idle threads you have read show how long ago they were active.
- **Where it runs:** the project, or for a thread started in a folder of many repos, the repo the agent worked in.
- **Pull requests:** the PR on a worktree thread's branch, the PRs the thread opened with `gh pr create`, and the PRs you linked in your messages. The row shows the newest PR's state, with a dot for failing checks, merge conflicts, requested changes or unresolved comments. Hover for every PR's checks, review, comments and lines changed, three at a time with arrows for more.
- **Agents:** spawned threads, forks and workflow agents sit under the thread that started them, folded behind a pill with their count and most urgent state. Claude Code subagents are listed too, with steps and run time; click one to open its prompt, steps and report.

## Requirements

- PR states and checks come from GitHub through your `gh` login. Without it, PRs still show but their state reads as unknown.
- Subagents are read for Claude Code threads only.
- To go back to bb's own list, use Settings → Appearance → Sidebar.
