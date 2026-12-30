Replaces bb's sidebar thread list. Each thread gets an avatar that moves with its state, and you can read and answer one thread while another stays open.

## What you get

- **Peek and reply:** press Space on a row, or its eye button, to read the thread's last reply beside the list and answer it there. Replies to a running thread are queued.
- **Live step:** a running row says what it is doing now, such as "Running npm test".
- **Search:** press `/` to filter by title, project or branch.
- **Snooze:** put a thread away for an hour, until tomorrow, until Monday or until it has news. It comes back by itself.
- **Do several at once:** select rows to mark read, snooze or archive together, and drag rows between sections or to reorder pins.
- **Layout:** Pinned threads first, then your own sections, then everything else by **Date**, **Project** or **Status**, with full or compact rows. Create, rename and delete sections from the list.
- **Avatars that show the state:** one per thread, the AI provider's logo with a ring around it that turns while it runs, knocks when it needs you, breaks when it fails and closes with a small celebration when it is done. Hover it for the model, how much effort it uses, the current step and the run time.
- **Status at a glance:** chips at the top count threads that need you, failed, are running or are unread. Click one to show only those threads, or **Next** to open the one that most needs you.
- **A time on every row:** run time while a thread works; the local time a thread started waiting for input or for its machine; queued, starting, provisioning or stopping; error; or finished and not read yet. Idle threads you have read show how long ago they were active.
- **Where it runs:** the project, or for a thread started in a folder of many repos, the repo the agent worked in.
- **Pull requests:** the PR on a worktree thread's branch, the PRs the thread opened with `gh pr create`, and the PRs you linked in your messages. The row says where the PR stands, such as "3 checks failing" or "Waiting for review". Hover for its way to a merge: checks, review, comments and conflicts, and the lines changed.
- **Agents:** spawned threads, forks and workflow agents sit under the thread that started them, folded behind a row of beads coloured by state. Claude Code subagents are listed too, with steps and run time.
- **Subagent pages:** click a subagent for its report and its prompt, opened into colourful parts you can jump between (what is done, the checks, what is left for you to decide), every file it changed with all the diffs together, and a timeline of what it did in plain words, with the images it saw, the output of its commands, what its tools answered and a chart of how long every step took. Show only the shell commands, code changes, images or failures, find a word in the steps, and watch it live while it runs.
- **Daily report:** one page on what your agents did today, live, and yesterday: the three things to do first, every run on a strip of the day, total run time, runs and tokens by project and model, PRs opened and merged, and failed runs. In the morning a line in the list says yesterday's report is ready. It uses no AI model, and you can turn it off in the settings.
- **30-day trends:** a bar per day for runs, run time, tokens or merged PRs, one project's part in them, a small report for each day as you drag across, and up to three things to improve. It keeps one small record per day on the computer that runs bb, without titles or messages, and deletes it after 30 days.

## Requirements

- PR states and checks come from GitHub through your `gh` login. Without it, PRs still show but their state reads as unknown.
- Subagents are read for Claude Code threads only.
- The daily report counts Claude Code tokens from its transcripts on the machine that runs bb. For other agents it uses the totals bb keeps, or says "unknown".
- To go back to bb's own list, use Settings → Appearance → Sidebar.
