import assert from "node:assert/strict";
import { test } from "node:test";
import type { PullRequest } from "./contract.ts";
import {
  agentNodes,
  agentState,
  badgeSince,
  buildLayout,
  createdPrUrls,
  currentStep,
  dateBucket,
  dropWrites,
  foldPathTo,
  asPatch,
  asTyped,
  blocksOf,
  changedFilesOf,
  chaptersOf,
  foldSubagentTrace,
  foldSubagents,
  formatAge,
  formatClock,
  formatDuration,
  formatTook,
  imagesNamedIn,
  inferRepo,
  isSnoozed,
  laneOf,
  linkedPrUrls,
  matchesQuery,
  modelOfLine,
  nextAttention,
  ALL_STEPS,
  inputLine,
  readable,
  commandsOfLine,
  isFiltering,
  matchesStep,
  layOutCommand,
  outputTail,
  parsePrUrl,
  promptOfLine,
  queryTokens,
  prSteps,
  prVerdict,
  rowBadge,
  prsKey,
  scanKeyOfPrsKey,
  sectionsOf,
  seenImage,
  shownSubagentState,
  snoozeChoices,
  snoozable,
  splitSnoozed,
  summarizeAgents,
  threadIdOfRepoKey,
  toPullRequest,
  workflowLabel,
  withTags,
  type AgentThread,
  type ListThread,
  type RawPullRequest,
  type StepFilter,
  type StepKind,
  type SubagentStep,
  type SubagentEvent,
  type TraceEvent,
  withReport,
  EMPTY_TRACE,
} from "./organize.ts";

const at = (y: number, m: number, d: number, h = 12, min = 0) =>
  new Date(y, m - 1, d, h, min).getTime();
const NOW = at(2026, 10, 29, 9, 30);

type TestThread = ListThread & AgentThread & { experimental_statusChangedAt: number };
function thread(id: string, extra: Partial<TestThread> = {}): TestThread {
  return {
    id,
    displayTitle: id,
    parentThreadId: null,
    lifecycleOwnerThreadId: null,
    originKind: null,
    originPluginId: null,
    isHidden: false,
    indicator: "none",
    hasPendingInteraction: false,
    isUnread: false,
    experimental_statusChangedAt: 0,
    sectionId: null,
    isPinned: false,
    pinnedAt: null,
    pinSortKey: null,
    status: "idle",
    latestAttentionAt: NOW - 60_000,
    ...extra,
  };
}

test("dateBucket splits on local midnight", () => {
  assert.equal(dateBucket(at(2026, 10, 29, 0, 0), NOW), "today");
  assert.equal(dateBucket(at(2026, 10, 28, 23, 59), NOW), "yesterday");
  assert.equal(dateBucket(at(2026, 10, 28, 0, 0), NOW), "yesterday");
  assert.equal(dateBucket(at(2026, 10, 27, 23, 59), NOW), "week");
  assert.equal(dateBucket(at(2026, 10, 23, 0, 0), NOW), "week");
  assert.equal(dateBucket(at(2026, 10, 22, 23, 59), NOW), "older");
});

test("rowBadge: needs you, host, then runtime, then unread", () => {
  const base = { status: "idle", runtimeStatus: "idle", indicator: "none", hasPendingInteraction: false, isUnread: false };
  const label = (extra: Partial<typeof base>) => rowBadge({ ...base, ...extra })?.label ?? null;
  assert.equal(label({ status: "active", runtimeStatus: "active", hasPendingInteraction: true }), "Waiting for input");
  assert.equal(label({ status: "active", runtimeStatus: "waiting-for-host" }), "Waiting for host");
  assert.equal(label({ status: "active", runtimeStatus: "provisioning" }), "Provisioning");
  assert.equal(label({ status: "active", runtimeStatus: "active" }), "Running");
  assert.equal(label({ status: "active", runtimeStatus: "some-newer-status" }), "Running");
  assert.equal(label({ status: "error", runtimeStatus: "error", isUnread: true }), "Error");
  assert.equal(label({ indicator: "unread-error", isUnread: true }), "Failed");
  assert.equal(label({ indicator: "unread-success", isUnread: true }), "Finished, not read yet");
  assert.equal(label({}), null);
});

test("badgeSince: first sight uses the last status change, a change seen here uses now", () => {
  const seen = new Map<string, { state: string; at: number }>();
  const t = { id: "t", experimental_statusChangedAt: 100 };
  const running = { tone: "running" as const, label: "Running" };
  assert.equal(badgeSince(seen, t, running, 500), 100);
  assert.equal(badgeSince(seen, t, running, 900), 100);
  assert.equal(badgeSince(seen, t, null, 1000), 1000);
  assert.equal(badgeSince(seen, t, running, 2000), 2000);
});

test("formatClock is local month, day and 24-hour time", () => {
  assert.equal(formatClock(at(2026, 11, 15, 1, 9)), "Nov 15, 01:09");
  assert.equal(formatClock(at(2026, 11, 15, 13, 45)), "Nov 15, 13:45");
  assert.equal(formatClock(at(2026, 11, 15, 1, 9), at(2026, 11, 15, 13, 45)), "01:09");
});

test("pinned, then sections in server order, then date buckets", () => {
  const threads = [
    thread("old", { latestAttentionAt: at(2026, 10, 1) }),
    thread("pinB", { isPinned: true, pinnedAt: 2 }),
    thread("pinA", { isPinned: true, pinnedAt: 1 }),
    thread("pinKeyed", { isPinned: true, pinnedAt: 9, pinSortKey: "a" }),
    thread("inSection", { sectionId: "s1" }),
    thread("ghostSection", { sectionId: "deleted" }),
    thread("running", { status: "active", latestAttentionAt: at(2026, 10, 2) }),
    thread("yday", { latestAttentionAt: at(2026, 10, 28) }),
  ];
  const layout = buildLayout(
    threads,
    [
      { id: "s2", name: "Empty" },
      { id: "s1", name: "Work" },
    ],
    { now: NOW, groupBy: "date", labelOf: () => "x" },
  );
  assert.deepEqual(layout.pinned.map((n) => n.thread.id), ["pinKeyed", "pinA", "pinB"]);
  assert.deepEqual(
    layout.sections.map((g) => [g.label, g.nodes.map((n) => n.thread.id)]),
    [
      ["Empty", []],
      ["Work", ["inSection"]],
    ],
  );
  assert.deepEqual(
    layout.rest.map((g) => [g.label, g.nodes.map((n) => n.thread.id)]),
    [
      ["Today", ["running", "ghostSection"]],
      ["Yesterday", ["yday"]],
      ["Older", ["old"]],
    ],
  );
});

test("children nest under their parent unless pinned or filed apart", () => {
  const layout = buildLayout(
    [
      thread("parent", { isPinned: true, pinnedAt: 1 }),
      thread("child", { parentThreadId: "parent" }),
      thread("grandchild", { parentThreadId: "child" }),
      thread("filed", { parentThreadId: "parent", sectionId: "s1" }),
      thread("loose", {}),
      thread("pinnedFork", { parentThreadId: "loose", isPinned: true, pinnedAt: 2 }),
      thread("orphan", { parentThreadId: "gone" }),
      thread("self", { parentThreadId: "self" }),
    ],
    [{ id: "s1", name: "Work" }],
    { now: NOW, groupBy: "date", labelOf: () => "x" },
  );
  assert.deepEqual(layout.pinned.map((n) => n.thread.id), ["parent", "pinnedFork"]);
  const [parent] = layout.pinned;
  assert.deepEqual(parent?.children.map((n) => n.thread.id), ["child"]);
  assert.equal(parent?.children[0]?.children[0]?.thread.id, "grandchild");
  assert.deepEqual(layout.sections[0]?.nodes.map((n) => n.thread.id), ["filed"]);
  assert.deepEqual(layout.rest[0]?.nodes.map((n) => n.thread.id).sort(), ["loose", "orphan", "self"]);
});

const worker = (id: string, owner: string, extra: Partial<TestThread> = {}) =>
  thread(id, { isHidden: true, originPluginId: "workflows", lifecycleOwnerThreadId: owner, ...extra });

test("workflow agents nest under their owner, one group per workflow; orphans are dropped", () => {
  const layout = buildLayout(
    [
      thread("origin"),
      thread("child", { parentThreadId: "origin" }),
      thread("fork", { parentThreadId: "origin", originKind: "fork" }),
      worker("w1", "origin", { displayTitle: "review-changes · 1" }),
      worker("w2", "origin", { displayTitle: "review-changes · 2" }),
      worker("w3", "origin", { displayTitle: "audit · 1" }),
      worker("custom", "origin", { displayTitle: "Check the auth module" }),
      worker("orphan", "gone", { displayTitle: "review-changes · 3" }),
      // Another plugin's hidden helper is not a workflow agent, so its owner does not adopt it
      // (app.tsx filters such threads out before layout).
      thread("helper", { isHidden: true, originPluginId: "other", lifecycleOwnerThreadId: "origin" }),
    ],
    [],
    { now: NOW, groupBy: "date", labelOf: () => "x" },
  );
  const ids = layout.rest.flatMap((g) => g.nodes.map((n) => n.thread.id)).sort();
  assert.deepEqual(ids, ["helper", "origin"]);
  const origin = layout.rest[0]!.nodes.find((n) => n.thread.id === "origin")!;
  assert.equal(origin.kind, null);
  assert.deepEqual(
    origin.children.map((n) => [n.thread.id, n.kind]).sort(),
    [
      ["child", "spawned"],
      ["fork", "fork"],
    ],
  );
  assert.deepEqual(
    origin.workflows.map((g) => [g.key, g.label, g.nodes.map((n) => n.thread.id).sort()]).sort(),
    [
      ["workflow:origin:Workflow agents", "Workflow agents", ["custom"]],
      ["workflow:origin:audit", "audit", ["w3"]],
      ["workflow:origin:review-changes", "review-changes", ["w1", "w2"]],
    ],
  );
  assert.ok(origin.workflows.every((g) => g.nodes.every((n) => n.kind === "workflow")));
  assert.equal(agentNodes(origin).length, 6);
});

test("a folded row reports its agents' most urgent states, nested ones included", () => {
  assert.equal(agentState(thread("a", { hasPendingInteraction: true, status: "error" })), "needs");
  assert.equal(agentState(thread("a", { indicator: "waiting-for-input" })), "needs");
  assert.equal(agentState(thread("a", { status: "error" })), "failed");
  assert.equal(agentState(thread("a", { indicator: "queued-failed", status: "active" })), "failed");
  assert.equal(agentState(thread("a", { status: "active" })), "running");
  assert.equal(agentState(thread("a", { indicator: "unread-success" })), "done");

  const layout = buildLayout(
    [
      thread("origin"),
      thread("child", { parentThreadId: "origin", status: "active" }),
      thread("grandchild", { parentThreadId: "child", hasPendingInteraction: true }),
      worker("w1", "origin", { displayTitle: "flow · 1", status: "error" }),
      worker("w2", "origin", { displayTitle: "flow · 2" }),
    ],
    [],
    { now: NOW, groupBy: "date", labelOf: () => "x" },
  );
  const origin = layout.rest[0]!.nodes[0]!;
  assert.deepEqual(summarizeAgents(agentNodes(origin)), { count: 4, needs: 1, failed: 1, running: 1 });
  assert.deepEqual(summarizeAgents([]), { count: 0, needs: 0, failed: 0, running: 0 });
});

test("foldPathTo opens every row above a thread, workflow group included", () => {
  const layout = buildLayout(
    [
      thread("origin"),
      thread("child", { parentThreadId: "origin" }),
      thread("grandchild", { parentThreadId: "child" }),
      worker("w1", "child", { displayTitle: "flow · 1" }),
    ],
    [],
    { now: NOW, groupBy: "date", labelOf: () => "x" },
  );
  const nodes = layout.rest[0]!.nodes;
  assert.deepEqual(foldPathTo(nodes, "origin"), []);
  assert.deepEqual(foldPathTo(nodes, "grandchild"), ["thread:origin", "thread:child"]);
  assert.deepEqual(foldPathTo(nodes, "w1"), ["thread:origin", "thread:child", "workflow:child:flow"]);
  assert.equal(foldPathTo(nodes, "missing"), null);
});

test("workflowLabel reads bb's default agent title", () => {
  assert.equal(workflowLabel("review-changes · 12"), "review-changes");
  assert.equal(workflowLabel("a · b · 3"), "a · b");
  assert.equal(workflowLabel("Check the auth module"), "Workflow agents");
  assert.equal(workflowLabel("review-changes · x"), "Workflow agents");
});

test("project grouping uses the row label, newest group first", () => {
  const labels: Record<string, string> = { a: "billing-service", b: "portfolio-v2", c: "billing-service" };
  const layout = buildLayout(
    [
      thread("a", { latestAttentionAt: at(2026, 10, 20) }),
      thread("b", { latestAttentionAt: at(2026, 10, 28) }),
      thread("c", { latestAttentionAt: at(2026, 10, 10) }),
    ],
    [],
    { now: NOW, groupBy: "project", labelOf: (t) => labels[t.id]! },
  );
  assert.deepEqual(
    layout.rest.map((g) => [g.label, g.nodes.map((n) => n.thread.id)]),
    [
      ["portfolio-v2", ["b"]],
      ["billing-service", ["a", "c"]],
    ],
  );
});

test("inferRepo prefers the folder the thread edited over ones it only read", () => {
  const root = "/Users/me/code";
  const items = [
    { type: "fileChange", changes: [{ path: `${root}/thread-organizer/app.tsx` }] },
    { type: "commandExecution", command: `cat ${root}/notes-app/a ${root}/notes-app/b ${root}/notes-app/c` },
    { type: "commandExecution", command: `grep -r x ${root}/notes-app/node_modules` },
    { type: "fileRead", path: `${root}/.claude/settings.json` },
  ];
  assert.equal(inferRepo(items, root), "thread-organizer");
  assert.equal(inferRepo(items.slice(1), `${root}/`), "notes-app");
});

test("inferRepo counts cd, breaks ties by recency, ignores the root itself", () => {
  const root = "/r";
  assert.equal(
    inferRepo(
      [
        { type: "commandExecution", command: "cd /r/new && git status" },
        { type: "commandExecution", command: "ls /r/old /r/old/x /r/old/y" },
      ],
      root,
    ),
    "new",
  );
  assert.equal(
    inferRepo(
      [
        { type: "fileRead", path: "/r/b/x" },
        { type: "fileRead", path: "/r/a/x" },
      ],
      root,
    ),
    "b",
  );
  assert.equal(inferRepo([{ type: "commandExecution", command: "cd /r && ls /rx/y" }], root), null);
  assert.equal(inferRepo([], ""), null);
});

test("createdPrUrls keeps links printed by gh pr create, oldest first, once each", () => {
  const out = "acting as: me\nhttps://github.com/get-bb/marketplace/pull/743\n";
  assert.deepEqual(
    createdPrUrls([
      { command: "gh pr list", aggregatedOutput: "https://github.com/a/b/pull/1" },
      { command: "cd x && gh  pr create --fill", aggregatedOutput: out },
      { command: "gh pr create --title t", aggregatedOutput: `already exists:\n${"https://github.com/get-bb/marketplace/pull/743"}` },
      { command: "git push && gh pr create", aggregatedOutput: "https://github.com/acme/billing-service/pull/2284" },
      { command: "gh pr create", aggregatedOutput: null },
      { aggregatedOutput: "https://github.com/a/b/pull/2" },
      // Mentions, not runs: quoted in a script, or a link that is not on its own line.
      { command: "python3 -c \"print('gh pr create' in s)\"", aggregatedOutput: "https://github.com/a/b/pull/3" },
      { command: "grep -n 'gh pr create' x.ts", aggregatedOutput: "x.ts:1: https://github.com/a/b/pull/4" },
      { command: "FOO=1 gh pr create", aggregatedOutput: "see https://github.com/a/b/pull/5 now" },
      { command: "GH_HOST=github.com gh pr create -f", aggregatedOutput: "  https://github.com/a/b/pull/6  " },
    ]),
    [
      "https://github.com/get-bb/marketplace/pull/743",
      "https://github.com/acme/billing-service/pull/2284",
      "https://github.com/a/b/pull/6",
    ],
  );
});

test("linkedPrUrls finds PR links anywhere in the user's messages, deep links as their PR", () => {
  assert.deepEqual(
    linkedPrUrls([
      "review https://github.com/acme/a/pull/12 please",
      "comment (https://github.com/acme/a/pull/12#discussion_r99) and [b](https://github.com/o/b.js/pull/3/files):",
      "not a PR: https://github.com/acme/a/issues/4",
    ]),
    ["https://github.com/acme/a/pull/12", "https://github.com/o/b.js/pull/3"],
  );
});

test("parsePrUrl splits a PR link and rejects anything else", () => {
  assert.deepEqual(parsePrUrl("https://github.com/get-bb/marketplace/pull/743"), {
    owner: "get-bb",
    repo: "marketplace",
    number: 743,
  });
  assert.equal(parsePrUrl("https://github.com/get-bb/marketplace/issues/743"), null);
  assert.equal(parsePrUrl("https://github.com/a/b/pull/1/files"), null);
});

test("toPullRequest maps GitHub's states onto the badge", () => {
  const raw = (o: Partial<RawPullRequest>, rollup: string | null = "SUCCESS"): RawPullRequest => ({
    number: 7,
    title: "t",
    url: "https://github.com/a/b/pull/7",
    state: "OPEN",
    isDraft: false,
    mergeable: "MERGEABLE",
    additions: 24,
    deletions: 0,
    commits: { nodes: [{ commit: { statusCheckRollup: rollup === null ? null : { state: rollup } } }] },
    ...o,
  });
  const url = "https://github.com/a/b/pull/7";
  assert.equal(toPullRequest(url, raw({})).state, "open");
  assert.equal(toPullRequest(url, raw({ isDraft: true })).state, "draft");
  assert.equal(toPullRequest(url, raw({ state: "MERGED" })).state, "merged");
  assert.equal(toPullRequest(url, raw({ state: "CLOSED" })).state, "closed");
  assert.equal(toPullRequest(url, raw({}, "FAILURE")).checks.state, "failing");
  assert.equal(toPullRequest(url, raw({}, "EXPECTED")).checks.state, "pending");
  assert.equal(toPullRequest(url, raw({}, null)).checks.state, "no_checks");
  assert.equal(toPullRequest(url, raw({ mergeable: "CONFLICTING" })).mergeability?.state, "conflicts");
  assert.deepEqual([toPullRequest(url, raw({})).additions, toPullRequest(url, raw({})).deletions], [24, 0]);
  // Checks by count, the review decision, and comments with the review threads still open.
  const busy = toPullRequest(url, {
    ...raw({ reviewDecision: "CHANGES_REQUESTED", comments: { totalCount: 2 }, reviewThreads: { totalCount: 3, nodes: [{ isResolved: true }, { isResolved: false }, { isResolved: false }] } }),
    commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE", contexts: {
      checkRunCountsByState: [{ state: "SUCCESS", count: 7 }, { state: "FAILURE", count: 2 }, { state: "IN_PROGRESS", count: 1 }],
      statusContextCountsByState: [{ state: "ERROR", count: 1 }, { state: "SUCCESS", count: 5 }],
    } } } }] },
  });
  assert.deepEqual(busy.checks, { state: "failing", passedCount: 12, failedCount: 3, pendingCount: 1 });
  assert.equal(toPullRequest(url, raw({ headRefName: "feature/x" })).headRefName, "feature/x");
  assert.deepEqual([busy.review, busy.comments], [{ state: "changes_requested" }, { total: 5, unresolved: 2 }]);
  assert.deepEqual(toPullRequest(url, null), {
    number: 7,
    title: url,
    url,
    state: "unknown",
    checks: { state: "unknown" },
  });
});

test("a PR's verdict names what stops it first, then what it waits for", () => {
  const pr = (patch: Partial<PullRequest>): PullRequest => ({
    number: 1,
    title: "t",
    url: "u",
    state: "open",
    checks: { state: "passing", passedCount: 4 },
    review: { state: "approved" },
    comments: { total: 2, unresolved: 0 },
    ...patch,
  });
  const failing = { state: "failing", passedCount: 3, failedCount: 1 };
  const say = (patch: Partial<PullRequest>) => prVerdict(pr(patch));
  assert.deepEqual(say({}), { tone: "good", text: "Approved, checks pass" });
  assert.equal(say({ checks: failing, mergeability: { state: "conflicts" } }).text, "Has merge conflicts");
  assert.deepEqual(say({ checks: failing }), { tone: "bad", text: "1 check failing" });
  assert.equal(say({ checks: { state: "pending", pendingCount: 2 } }).text, "2 checks running");
  assert.equal(say({ comments: { total: 2, unresolved: 2 } }).text, "2 comments to resolve");
  assert.equal(say({ state: "draft" }).text, "Draft");
  assert.equal(say({ review: { state: "review_required" } }).text, "Waiting for review");
  assert.equal(say({ review: { state: "none" }, checks: { state: "no_checks" } }).text, "Open");
  assert.equal(say({ state: "merged", checks: failing }).text, "Merged");

  assert.deepEqual(prSteps(pr({ checks: failing }))!.map((s) => [s.tone, s.text]), [
    ["bad", "3 of 4"],
    ["good", "Approved"],
    ["good", "None open"],
    ["quiet", "Open"],
  ]);
  assert.equal(prSteps(pr({ state: "merged" })), null);
});

test("prsKey re-reads history per turn and refreshes states per tick", () => {
  const t = { id: "thr_1", latestAttentionAt: 5, status: "idle" };
  assert.equal(scanKeyOfPrsKey(prsKey(t, 1)), scanKeyOfPrsKey(prsKey(t, 2)));
  assert.notEqual(prsKey(t, 1), prsKey(t, 2));
  assert.equal(threadIdOfRepoKey(prsKey(t, 3)), "thr_1");
});

test("subagent state comes from its local_agent task, merged across reads", () => {
  const started = (id: string, at: number, item: Partial<SubagentEvent["item"]> = {}): SubagentEvent => ({
    seq: at,
    type: "item/started",
    at,
    item: { type: "commandExecution", id, ...item },
  });
  const finished = (parent: string, taskStatus: string, at: number): SubagentEvent => ({
    seq: at,
    type: "item/backgroundTask/completed",
    at,
    item: { type: "backgroundTask", id: `${parent}-task`, taskType: "local_agent", taskStatus, parentToolCallId: parent, usage: { toolUses: 9, durationMs: 4000 } },
  });
  const task = (parent: string, at: number, taskType = "local_agent") =>
    started(`${parent}-task`, at, { type: "backgroundTask", taskType, taskStatus: "running", parentToolCallId: parent });
  // The delegation item says nothing useful: a background one "completes" at launch.
  const first = foldSubagents([], [
    ...["ok", "bad", "gone", "codex"].map((id, i) => started(id, 1000 + i, { type: "delegation", label: id })),
    task("ok", 1100),
    task("bad", 1100),
    task("gone", 1100),
    started("step1", 1200, { parentToolCallId: "ok" }),
    started("step2", 1300, { parentToolCallId: "ok" }),
    started("bash", 1300, { type: "backgroundTask", taskType: "local_bash", parentToolCallId: "ok" }),
  ]);
  assert.deepEqual(
    first.map((a) => [a.id, a.state, a.steps]),
    [["ok", "running", 2], ["bad", "running", 0], ["gone", "running", 0], ["codex", "started", 0]],
  );
  // A later read finishes them; usage wins over the counted steps.
  const second = foldSubagents(first, [finished("ok", "completed", 5000), finished("bad", "killed", 5000), finished("gone", "stopped", 5000)]);
  assert.deepEqual(
    second.map((a) => [a.id, a.state, a.steps, a.durationMs]),
    [["ok", "done", 9, 4000], ["bad", "failed", 9, 4000], ["gone", "failed", 9, 4000], ["codex", "started", 0, null]],
  );
  // A task bb never saw finish is "started" once its thread cannot be running it.
  assert.equal(shownSubagentState(first[0]!, true), "running");
  assert.equal(shownSubagentState(first[0]!, false), "started");
  assert.equal(shownSubagentState(second[0]!, false), "done");
  // Subagents count toward the pill: running and failed are urgent, done and started are not.
  assert.deepEqual(summarizeAgents([], () => [], ["running", "failed", "done", "started"]), { count: 4, needs: 0, failed: 1, running: 1 });
  assert.deepEqual([formatDuration(42_000), formatDuration(14 * 60_000), formatDuration(65 * 60_000)], ["42s", "14m", "1h 5m"]);
  assert.deepEqual(
    [-5, 59_000, 4 * 60_000, 3 * 3_600_000, 47 * 3_600_000, 9 * 24 * 3_600_000, 400 * 24 * 3_600_000].map(formatAge),
    ["now", "now", "4m", "3h", "1d", "1w", "1y"],
  );
});

test("a subagent's trace: bb's step lines, its messages, and its handback as the report", () => {
  const ev = (type: string, item: TraceEvent["item"], sessionId?: string, at = 1_000): TraceEvent => ({ seq: at, type, at, item, sessionId });
  const look = (pending: string, completed: string, title: string) => ({ label: { pending, completed }, title, icon: { glyph: "Terminal" } });
  const command = "cd /repo && git status\ngit log -1";
  const cmd = { type: "commandExecution", id: "c1", parentToolCallId: "d1", command, presentation: look("Running command", "Ran command", "cd /repo && git…") };
  const first = foldSubagentTrace(EMPTY_TRACE, "d1", [
    ev("item/started", { type: "backgroundTask", id: "t1", taskType: "local_agent", familyId: "a123", parentToolCallId: "d1" }, "sess-1"),
    ev("item/started", cmd),
    ev("item/completed", { type: "reasoning", id: "r1", parentToolCallId: "d1" }),
    ev("item/started", { type: "commandExecution", id: "other", parentToolCallId: "d2", presentation: look("Running command", "Ran command", "ls") }),
  ]);
  assert.deepEqual(first.steps.map((s) => [s.verb, s.text, s.state, s.full, s.ms]), [["Running command", "git status", "running", command, null]]);
  assert.deepEqual([first.sessionId, first.agentId], ["sess-1", "a123"]);
  // A later read completes the step in place and adds the rest.
  const second = foldSubagentTrace(first, "d1", [
    ev("item/completed", { ...cmd, status: "completed" }, undefined, 3_500),
    ev("item/completed", { type: "fileChange", id: "f1", parentToolCallId: "d1", status: "failed", changes: [{ path: "/repo/app.tsx", diff: "--- a/app.tsx\n+++ b/app.tsx\n-old\n+new\n+more\n" }], presentation: look("Editing file", "Edited file", "app.tsx") }),
    ev("item/started", { type: "imageView", id: "i1", parentToolCallId: "d1", path: "/tmp/shots/after.png" }),
    ev("item/completed", { type: "imageView", id: "i1", parentToolCallId: "d1", path: "/tmp/shots/after.png" }),
    ev("item/completed", { type: "agentMessage", id: "m1", parentToolCallId: "d1", text: "Found it." }),
    ev("item/completed", { type: "toolCall", id: "h1", tool: "SubagentHandback", parentToolCallId: "d1", arguments: { message: "**Done.**" } }),
  ]);
  assert.deepEqual(second.steps.map((s) => [s.kind, s.verb, s.text, s.state, s.ms]), [
    ["command", "Ran command", "git status", "done", 2_500],
    ["edit", "Edited file", "app.tsx", "failed", null],
    ["image", "Viewed image", "after.png", "done", null],
    ["message", "", "Found it.", "done", null],
  ]);
  assert.deepEqual(second.steps.map((s) => s.lines), [null, { added: 2, removed: 1 }, null, null]);
  assert.equal(second.report, "**Done.**");
  // A very long command is cut, and says so.
  const long = foldSubagentTrace(EMPTY_TRACE, "d1", [ev("item/started", { ...cmd, command: "x".repeat(5_000) })]).steps[0]!;
  assert.deepEqual([long.text.length, long.full?.length, long.full?.at(-1)], [300, 2_001, "…"]);
  // Without a handback, a finished subagent's last message is its report, shown once.
  const noHandback = { ...second, report: null };
  assert.equal(withReport(noHandback, false).report, null);
  assert.deepEqual([withReport(noHandback, true).report, withReport(noHandback, true).steps.length], ["Found it.", 3]);
});

test("steps become chapters: each message opens one, and steps before the first have none", () => {
  const step = (id: string, kind: StepKind = "command"): SubagentStep => ({ id, kind, icon: "", verb: "", text: id, full: null, about: null, state: "done", startedAt: 0, ms: null, lines: null, seq: 0 });
  const shape = (steps: SubagentStep[]) => chaptersOf(steps).map((c) => [c.message?.id ?? null, c.steps.map((s) => s.id).join("")]);
  assert.deepEqual(shape([]), []);
  assert.deepEqual(shape([step("a"), step("b")]), [[null, "ab"]]);
  assert.deepEqual(shape([step("a"), step("M", "message"), step("N", "message"), step("b"), step("c")]), [[null, "a"], ["M", ""], ["N", "bc"]]);
});

test("a tool's input reads as one line in the list, and its JSON is indented", () => {
  assert.equal(inputLine({ id: "sales/2024", open: true, n: 3, none: "", list: [1], text: "two\n lines" }), "id: sales/2024 · open: true · n: 3 · text: two lines");
  assert.deepEqual([undefined, "plain", '{"a":1}', "[cut off", { a: 1 }].map(readable), ["", "plain", '{\n  "a": 1\n}', "[cut off", '{\n  "a": 1\n}']);
  const call = { seq: 1, type: "item/completed", at: 5, item: { type: "toolCall", id: "t", parentToolCallId: "a", tool: "get", arguments: { id: "sales/2024" } } };
  assert.equal(foldSubagentTrace(EMPTY_TRACE, "a", [call]).steps[0]!.text, "id: sales/2024");
});

test("steps are filtered by any of the kinds picked, then narrowed by failed, slow and words", () => {
  const step = (id: string, over: Partial<SubagentStep>): SubagentStep => ({ id, kind: "command", icon: "", verb: "Ran command", text: "", full: null, about: null, state: "done", startedAt: 0, ms: 5, lines: null, seq: 0, ...over });
  const steps = [
    step("a", { text: "npm test", about: "Run the card tests", ms: 12_000 }),
    step("b", { text: "ls", state: "failed" }),
    step("c", { kind: "edit", text: "card.ts", full: "/work/src/card.ts" }),
    step("d", { kind: "message", text: "The card is done", ms: null }),
  ];
  const shown = (over: Partial<StepFilter>) => steps.filter((s) => matchesStep(s, { ...ALL_STEPS, ...over })).map((s) => s.id).join("");
  assert.deepEqual(
    [{}, { kinds: ["edit", "message"] }, { failed: true }, { kinds: ["edit"], failed: true }, { slow: true }, { query: "CARD" }, { query: "src card" }, { kinds: ["command"], query: "card" }].map((f) => shown(f as Partial<StepFilter>)),
    ["abcd", "cd", "b", "", "a", "acd", "c", "a"],
  );
  assert.deepEqual([isFiltering(ALL_STEPS), isFiltering({ ...ALL_STEPS, query: "  " }), isFiltering({ ...ALL_STEPS, slow: true })], [false, false, true]);
});

test("a stored edit becomes a patch: it gets the @@ line it lacks, and keeps one it has", () => {
  assert.deepEqual(asPatch("--- a/x.ts\n+++ b/x.ts\n-old\n+new\n+more\n"), { patch: "--- a/x.ts\n+++ b/x.ts\n@@ -1,1 +1,2 @@\n-old\n+new\n+more\n", placed: false });
  assert.deepEqual(asPatch("--- /dev/null\n+++ b/x.ts\n+one\n+two"), { patch: "--- /dev/null\n+++ b/x.ts\n@@ -0,0 +1,2 @@\n+one\n+two\n", placed: true });
  assert.equal(asPatch("--- /dev/null\n+++ b/empty.ts\n").patch, "--- /dev/null\n+++ b/empty.ts\n@@ -0,0 +0,0 @@\n");
  // Lines only put in say nothing about where in the file they went.
  assert.equal(asPatch("--- a/x.ts\n+++ b/x.ts\n+import y;\n").placed, false);
  // A removed line that starts with dashes is not a header.
  assert.equal(asPatch("--- sql comment\n+-- better\n").patch, "@@ -1,1 +1,1 @@\n--- sql comment\n+-- better\n");
  const placed = "--- a/x\n+++ b/x\n@@ -4 +4 @@\n-a\n+b\n";
  assert.deepEqual(asPatch(placed), { patch: placed, placed: true });
});

test("a command's output loses its colours, and a long one keeps its end", () => {
  assert.deepEqual(outputTail("\x1b[31mred\x1b[0m\n\n"), { text: "red", cut: false });
  const long = outputTail(`${"line\n".repeat(10_000)}Error: it broke`);
  assert.deepEqual([long.cut, long.text.length <= 20_000, long.text.startsWith("line\n"), long.text.endsWith("Error: it broke")], [true, true, true, true]);
  // One endless line is cut in its middle.
  assert.equal(outputTail("x".repeat(30_000)).text.length, 20_000);
});

test("a command is laid out with one part per line, and only its space changes", () => {
  assert.equal(layOutCommand("cd a && npm test 2>&1 | tail -5; echo done"), "cd a &&\nnpm test 2>&1 | tail -5;\necho done");
  assert.equal(layOutCommand(`grep -rn "a && b; c | d" ${"src/long/path ".repeat(6)}| grep -v 'x;y' | head`), `grep -rn "a && b; c | d" ${"src/long/path ".repeat(6)}|\n  grep -v 'x;y' |\n  head`);
  assert.equal(layOutCommand("for f in *.ts; do wc -l $f; done"), "for f in *.ts; do wc -l $f;\ndone");
  for (const same of ["python3 - <<'EOF'\na = 1; b = 'it' && 2\nEOF\n", "echo $(ls; pwd) # it's; fine", "case x in a) b;; esac", "cat <<< 'a;b'", "echo a\\; b", "ls 'cut off; here…"]) assert.equal(layOutCommand(same), same);
  assert.equal(layOutCommand("cat <<EOF > a && cat a\nx; y\nEOF\nls; pwd"), "cat <<EOF > a && cat a\nx; y\nEOF\nls;\npwd");
});

test("a transcript line tells what its commands are for", () => {
  const line = (...content: unknown[]) => JSON.stringify({ type: "assistant", message: { role: "assistant", content } });
  const bash = { type: "tool_use", name: "Bash", input: { command: "ls", description: " List files " } };
  assert.deepEqual(commandsOfLine(line({ type: "text", text: "x" }, bash, { ...bash, input: { command: "pwd" } })), [{ command: "ls", about: "List files" }]);
  // A result that quotes one is not one.
  assert.deepEqual(commandsOfLine(JSON.stringify({ type: "user", message: { content: '"Bash"' } })), []);
  assert.deepEqual(commandsOfLine('{"Bash" cut'), []);
});

test("a step's or a watched run's time goes down to the second", () => {
  assert.deepEqual([-5, 420, 9_960, 59_400, 59_600, 845_000, 3_900_000].map(formatTook), ["0.0s", "0.4s", "10s", "59s", "1m 00s", "14m 05s", "1h 05m"]);
});

test("a subagent transcript's first message is its prompt; its first assistant line names its model", () => {
  assert.equal(promptOfLine(JSON.stringify({ type: "attachment", attachment: { content: "CLAUDE.md" } })), null);
  assert.equal(promptOfLine(JSON.stringify({ type: "user", message: { role: "user", content: "Fix the bug" } })), "Fix the bug");
  assert.equal(
    promptOfLine(JSON.stringify({ message: { content: [{ type: "text", text: "Part one" }, { type: "image" }, { type: "text", text: "two" }] } })),
    "Part one\ntwo",
  );
  assert.equal(promptOfLine("{not json"), null);
  const assistant = JSON.stringify({ type: "assistant", message: { role: "assistant", model: "claude-opus-5-5", content: [] } });
  assert.equal(modelOfLine(assistant), "claude-opus-5-5");
  // A user line that quotes a model (a tool result) is not the agent's own model.
  assert.equal(modelOfLine(JSON.stringify({ type: "user", message: { role: "user", content: '"assistant" said "model":"x"' } })), null);
});

test("a report opens into its parts, by headings, else bold lines, else labels", () => {
  const parts = (text: string) => sectionsOf(text).map(({ title, topic, body }) => [title, topic, body]);
  assert.deepEqual(
    parts("## All 3 done\nFine.\n\n### Per task\n1. a\n#### Detail\nx\n### Checks\n```\n### not one\n```\n### Decisions for you (first the big one)\n- b"),
    [
      ["All 3 done", "lead", "Fine."],
      ["Per task", "tasks", "1. a\n#### Detail\nx"],
      ["Checks", "checks", "```\n### not one\n```"],
      ["Decisions for you (first the big one)", "decide", "- b"],
    ],
  );
  // One title over bold lines: the bold lines are the parts.
  assert.deepEqual(parts("# Audit\nI looked.\n\n**Files**\n- `a.ts`\n\n**Theme:** pastel\n\nSee **this**."), [
    ["Audit", "lead", "I looked."],
    ["Files", "files", "- `a.ts`"],
    ["Theme", "other", "pastel\n\nSee **this**."],
  ]);
  assert.deepEqual(parts("You test it.\n\nHow to work:\n1. Read"), [[null, "lead", "You test it."], ["How to work", "tasks", "1. Read"]]);
  assert.deepEqual([parts("Just this."), parts("  ")], [[[null, "lead", "Just this."]], []]);
});

test("a part's lists come apart into items, each with what is under it and what it says of itself", () => {
  const blocks = blocksOf("All of it:\n1. **Map: done.** Good\n   - failed first\n\n   ```\n   code\n   ```\n2. **Bar: PARTIAL.**\n3. **Shader: skipped**\n4. All done: ok\n\nThe end.\n- [x] tick");
  assert.deepEqual(blocks.map((block) => (block.kind === "text" ? block.text : block.items.length)), ["All of it:", 4, "The end.", 1]);
  const items = blocks.flatMap((block) => (block.kind === "list" ? block.items : []));
  assert.deepEqual(items.map((item) => [item.number, item.verdict]), [["1", "done"], ["2", "partly"], ["3", "not"], ["4", null], [null, "done"]]);
  assert.equal(items[0]!.text, "**Map: done.** Good\n- failed first\n\n```\ncode\n```");
  assert.equal(items[4]!.text, "tick");
  assert.deepEqual(blocksOf("```\n- code\n```"), [{ kind: "text", text: "```\n- code\n```" }]);
});

test("a prompt keeps its lines, and the signs Markdown would take; a report its <words>", () => {
  assert.equal(asTyped("- Not kit.*, app.*, `a*b*c` or <name>\n**Never** ~46"), "- Not kit.\\*, app.\\*, `a*b*c` or \\<name>  \n**Never** \\~46  ");
  assert.equal(asTyped("```\n<a>\n```\n* one"), "```\n<a>\n```\n* one  ");
  assert.equal(asTyped("$a$ f[i](j) [docs](https://a.b)"), "\\$a\\$ f\\[i](j) [docs](https://a.b)  ");
  assert.equal(asTyped("src/__tests__/a.ts, __init__.py, snake_case, a\\.b"), "src/\\_\\_tests\\_\\_/a.ts, \\_\\_init\\_\\_.py, snake_case, a\\\\.b  ");
  assert.equal(withTags("Sends <finding>, `<b>` and *this*<br> <https://a.b>"), "Sends \\<finding>, `<b>` and *this*<br> <https://a.b>");
});

test("a subagent's edits add up by file, and a report's words find the images it looked at", () => {
  const step = (kind: StepKind, id: string, full: string, state: SubagentStep["state"] = "done"): SubagentStep => ({
    id, kind, icon: "", verb: "", text: full.slice(full.lastIndexOf("/") + 1), full, about: null, state, startedAt: 0, ms: null, lines: kind === "edit" ? { added: 3, removed: 1 } : null, seq: 0,
  });
  const files = changedFilesOf([step("edit", "1", "/a/x.ts"), step("edit", "2", "/b/x.ts"), step("read", "3", "/a/x.ts"), step("edit", "4", "/a/x.ts"), step("edit", "5", "/a/x.ts", "failed")]);
  assert.deepEqual(files.map((file) => [file.path, file.edits.map((edit) => edit.id), file.added, file.removed]), [["/a/x.ts", ["1", "4"], 6, 2], ["/b/x.ts", ["2"], 3, 1]]);
  const looks = [step("image", "1", "/s/a.png"), step("image", "2", "/s/b.png"), step("image", "3", "/s/a.png"), step("image", "4", "/s/c.png")];
  assert.deepEqual(imagesNamedIn("Shots: `c.png`, /s/a.png and data-b.png", looks).map((image) => image.id), ["4", "3"]);
});

test("an image is found as the subagent saw it, by its path and the time nearest", async () => {
  const at = Date.parse("2026-01-01T10:00:00Z");
  const look = (id: string, seconds: number, path = "/s/a.png") => JSON.stringify({ timestamp: new Date(at + seconds * 1000).toISOString(), message: { content: [{ type: "tool_use", id, name: "Read", input: { file_path: path } }] } });
  const got = (id: string, data: string) => JSON.stringify({ message: { content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "image", source: { type: "base64", media_type: "image/png", data } }] }] } });
  const lines = [look("t1", 0), look("t2", 0, "/s/b.png"), got("t2", "other"), got("t1", "first"), look("t3", 60), got("t3", "second"), '{"cut "/s/a.png"'];
  assert.deepEqual(await seenImage(lines, "/s/a.png", at + 8), { type: "image/png", data: "first" });
  assert.deepEqual(await seenImage(lines, "/s/a.png", at + 60_008), { type: "image/png", data: "second" });
  // Looked at when the transcript has no look: the file has to do.
  assert.equal(await seenImage(lines, "/s/a.png", at + 30_000), null);
});

const layoutOf = (threads: TestThread[], groupBy: "date" | "status" = "status") =>
  buildLayout(threads, [], { now: NOW, groupBy, labelOf: () => "x" });

test("by status, a row sits in the most urgent state of its whole tree", () => {
  const { rest } = layoutOf([
    thread("idle"),
    thread("read-late", { isUnread: true }),
    thread("parent"),
    thread("asks", { parentThreadId: "parent", hasPendingInteraction: true }),
    thread("busy", { status: "active" }),
    thread("broken", { status: "error" }),
  ]);
  assert.deepEqual(
    rest.map((g) => [g.label, g.nodes.map((n) => n.thread.id)]),
    [
      ["Needs you", ["parent"]],
      ["Failed", ["broken"]],
      ["Running", ["busy"]],
      ["Unread", ["read-late"]],
      ["Idle", ["idle"]],
    ],
  );
  assert.equal(laneOf(rest[0]!.nodes[0]!), "needs");
});

test("a snoozed row wakes on time, on news in its tree, and when asked something", () => {
  const node = (threads: TestThread[]) => layoutOf(threads).rest.flatMap((g) => g.nodes)[0]!;
  const quiet = node([thread("a")]);
  assert.equal(isSnoozed(quiet, undefined, NOW), false);
  assert.equal(isSnoozed(quiet, { at: NOW, until: NOW + 1 }, NOW), true);
  assert.equal(isSnoozed(quiet, { at: NOW, until: NOW }, NOW), false);
  assert.equal(isSnoozed(quiet, { at: NOW, until: null }, NOW + 1e12), true);
  // Snoozed while running: stays away until the turn's end changes its status.
  assert.equal(isSnoozed(node([thread("a", { status: "active" })]), { at: NOW, until: null }, NOW), true);
  assert.equal(isSnoozed(node([thread("a", { experimental_statusChangedAt: NOW + 5 })]), { at: NOW, until: null }, NOW), false);
  assert.equal(isSnoozed(node([thread("a", { hasPendingInteraction: true })]), { at: NOW, until: null }, NOW), false);
  const withChild = node([thread("a"), thread("kid", { parentThreadId: "a", latestAttentionAt: NOW + 5 })]);
  assert.equal(isSnoozed(withChild, { at: NOW, until: null }, NOW), false);
});

test("splitSnoozed takes the whole row out, children included, soonest back first", () => {
  const all = layoutOf([thread("a"), thread("kid", { parentThreadId: "a" }), thread("b"), thread("c")], "date");
  const { layout, snoozed } = splitSnoozed(
    all,
    { a: { at: NOW, until: null }, b: { at: NOW, until: NOW + 10 }, gone: { at: NOW, until: null } },
    NOW,
  );
  assert.deepEqual(snoozed.map((n) => n.thread.id), ["b", "a"]);
  assert.deepEqual(snoozed[1]!.children.map((n) => n.thread.id), ["kid"]);
  assert.deepEqual(layout.rest.map((g) => g.nodes.map((n) => n.thread.id)), [["c"]]);
});

test("only a top row with nothing waiting on you under it can be snoozed", () => {
  const asks = { hasPendingInteraction: true };
  const ids = snoozable([
    thread("calm"),
    thread("calmKid", { parentThreadId: "calm" }),
    thread("asks", asks),
    thread("top"),
    thread("mid", { parentThreadId: "top" }),
    thread("deep", { parentThreadId: "mid", ...asks }),
    thread("filed", { sectionId: "s1" }),
    thread("pinnedKid", { parentThreadId: "top", isPinned: true }),
  ]);
  assert.deepEqual([...ids].sort(), ["calm", "filed", "pinnedKid"]);
});

test("snooze choices land at 09:00, and Monday is never today", () => {
  const monday = (now: number) => new Date(snoozeChoices(now).find((c) => c.id === "monday")!.until!);
  // 2026-10-29 is a Thursday; 2026-11-02 and 2026-11-09 are Mondays, 2026-11-01 a Sunday.
  assert.equal(monday(NOW).getTime(), at(2026, 11, 2, 9));
  assert.equal(monday(at(2026, 11, 2)).getTime(), at(2026, 11, 9, 9));
  assert.equal(monday(at(2026, 11, 1)).getTime(), at(2026, 11, 2, 9));
  assert.equal(snoozeChoices(NOW).find((c) => c.id === "tomorrow")!.until, at(2026, 10, 30, 9));
});

test("search needs every word, in any field", () => {
  const fields = ["Fix flaky checkout test", "mobile-app", null, "fix/checkout-e2e", "#412"];
  assert.equal(matchesQuery(queryTokens("  Checkout MOBILE "), fields), true);
  assert.equal(matchesQuery(queryTokens("#412"), fields), true);
  assert.equal(matchesQuery(queryTokens("checkout web"), fields), false);
});

test("next goes through questions, failures, then unread, and wraps", () => {
  const list = [
    thread("unread", { isUnread: true }),
    thread("asks", { hasPendingInteraction: true, status: "active" }),
    thread("failed", { indicator: "unread-error", status: "error", isUnread: true }),
    thread("failed-read", { status: "error" }),
    thread("busy", { status: "active", isUnread: true }),
  ];
  const next = (from: string | null) => nextAttention(list, from)?.id ?? null;
  assert.deepEqual([next(null), next("asks"), next("failed"), next("unread"), next("busy")], ["asks", "failed", "unread", "asks", "asks"]);
  assert.equal(nextAttention([list[1]!], "asks"), null);
  assert.equal(nextAttention([thread("a")], null), null);
});

test("a drop pins, files or unfiles, and does nothing where the row already is", () => {
  const loose = { id: "a", isPinned: false, sectionId: null };
  const pin = { id: "a", isPinned: true, sectionId: "s" };
  const between = { kind: "pinned", previousThreadId: "x", nextThreadId: "y" } as const;
  const reorder = { op: "reorder", previousThreadId: "x", nextThreadId: "y" };
  assert.deepEqual(dropWrites(loose, between), [{ op: "pin" }, reorder]);
  assert.deepEqual(dropWrites(pin, between), [reorder]);
  assert.deepEqual(dropWrites(loose, { kind: "pinned", previousThreadId: null, nextThreadId: null }), [{ op: "pin" }]);
  assert.deepEqual(dropWrites(pin, { kind: "pinned", previousThreadId: "a", nextThreadId: "y" }), []);
  assert.deepEqual(dropWrites(loose, { kind: "section", sectionId: "s" }), [{ op: "section", sectionId: "s" }]);
  assert.deepEqual(dropWrites(pin, { kind: "section", sectionId: "s" }), [{ op: "unpin" }]);
  assert.deepEqual(dropWrites(pin, { kind: "rest" }), [{ op: "unpin" }, { op: "section", sectionId: null }]);
  assert.deepEqual(dropWrites(loose, { kind: "rest" }), []);
});

test("currentStep names what a running thread is doing", () => {
  assert.equal(currentStep({ type: "reasoning", id: "1" }), "Thinking");
  assert.equal(
    currentStep({ type: "commandExecution", id: "2", presentation: { label: { pending: "Running command" }, title: "npm test\nmore" } }),
    "Running npm test",
  );
  assert.equal(currentStep({ type: "mystery", id: "3" }), null);
});
