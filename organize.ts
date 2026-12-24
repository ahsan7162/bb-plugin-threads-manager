// Pure grouping and repo-detection logic for the thread list. No I/O, so
// organize.test.ts covers it directly; server.ts and app.tsx both import it.
import type { PullRequest } from "./contract";

export type GroupBy = "date" | "project" | "status";
export type Bucket = "today" | "yesterday" | "week" | "older";

export const BUCKET_LABELS: Record<Bucket, string> = {
  today: "Today",
  yesterday: "Yesterday",
  week: "This week",
  older: "Older",
};
const BUCKET_ORDER: readonly Bucket[] = ["today", "yesterday", "week", "older"];
/** The status groups, most urgent first. */
const LANES = [
  { key: "needs", label: "Needs you" },
  { key: "failed", label: "Failed" },
  { key: "running", label: "Running" },
  { key: "unread", label: "Unread" },
  { key: "idle", label: "Idle" },
] as const;
export type Lane = (typeof LANES)[number]["key"];
const BUSY = new Set(["starting", "active", "pending", "stopping"]);

/** The fields grouping reads; bb's PluginSidebarThread satisfies it. */
export interface ListThread {
  id: string;
  displayTitle: string;
  parentThreadId: string | null;
  lifecycleOwnerThreadId: string | null;
  originKind: string | null;
  originPluginId: string | null;
  isHidden: boolean;
  sectionId: string | null;
  isPinned: boolean;
  pinnedAt: number | null;
  pinSortKey: string | null;
  status: string;
  latestAttentionAt: number;
  indicator: string;
  hasPendingInteraction: boolean;
  isUnread: boolean;
}

/** How a nested thread came to exist under the one above it. */
export type AgentKind = "spawned" | "fork" | "workflow";

/** bb's workflows plugin runs each agent as a hidden thread owned by the thread that started the run. */
export const WORKFLOWS_PLUGIN = "workflows";

export function isWorkflowWorker(thread: { isHidden: boolean; originPluginId: string | null }): boolean {
  return thread.isHidden && thread.originPluginId === WORKFLOWS_PLUGIN;
}

export function agentKind(thread: { isHidden: boolean; originPluginId: string | null; originKind: string | null }): AgentKind {
  if (isWorkflowWorker(thread)) return "workflow";
  return thread.originKind === "fork" ? "fork" : "spawned";
}

export interface TreeNode<T> {
  thread: T;
  /** Null for a row shown at the top of its group. */
  kind: AgentKind | null;
  /** Spawned children and forks. */
  children: TreeNode<T>[];
  /** Workflow agents, one group per workflow. */
  workflows: WorkflowGroup<T>[];
}
export interface WorkflowGroup<T> {
  /** Fold key, unique in the list. */
  key: string;
  label: string;
  nodes: TreeNode<T>[];
}
export interface Group<T> {
  key: string;
  label: string;
  nodes: TreeNode<T>[];
}
export interface Layout<T> {
  pinned: TreeNode<T>[];
  sections: Group<T>[];
  rest: Group<T>[];
}

/**
 * Local-calendar bucket. "This week" is the 5 days before yesterday (a rolling
 * week including today), not the calendar week. Days step with setDate so DST
 * days of 23 or 25 hours land correctly.
 */
export function dateBucket(at: number, now: number): Bucket {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (at >= start.getTime()) return "today";
  start.setDate(start.getDate() - 1);
  if (at >= start.getTime()) return "yesterday";
  start.setDate(start.getDate() - 5);
  return at >= start.getTime() ? "week" : "older";
}

/**
 * When a thread last did something. Reading a thread bumps `updatedAt`, so
 * that field would move old threads into Today; running threads count as now.
 */
export function activityAt(thread: ListThread, now: number): number {
  return BUSY.has(thread.status) ? now : thread.latestAttentionAt;
}

/**
 * Pinned first, then each custom section in server order (empty ones too, so a
 * new section shows), then everything else by date bucket, by status or by `labelOf`.
 * Children sit under their parent wherever it is placed, unless pinned or put
 * in another section on their own; a child whose parent is not listed stands alone.
 * Workflow agents sit under the thread that owns them, grouped per workflow; one
 * whose owner is not listed is dropped, since bb keeps those threads hidden.
 */
export function buildLayout<T extends ListThread>(
  threads: readonly T[],
  sections: readonly { id: string; name: string }[],
  options: { now: number; groupBy: GroupBy; labelOf: (thread: T) => string },
): Layout<T> {
  const { now } = options;
  const byNewest = (a: T, b: T) => activityAt(b, now) - activityAt(a, now);
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const childrenOf = new Map<string, T[]>();
  const roots: T[] = [];
  for (const thread of threads) {
    const worker = isWorkflowWorker(thread);
    const parentId = byId.has(thread.parentThreadId ?? "")
      ? thread.parentThreadId
      : worker
        ? thread.lifecycleOwnerThreadId
        : null;
    const parent = parentId === thread.id ? undefined : byId.get(parentId ?? "");
    if (worker && parent === undefined) continue;
    // A child the user pinned or filed apart from its parent goes where they put it.
    const placedApart =
      parent !== undefined &&
      ((thread.isPinned && !parent.isPinned) ||
        (thread.sectionId !== null && thread.sectionId !== parent.sectionId));
    if (parent !== undefined && !placedApart) {
      childrenOf.set(parent.id, [...(childrenOf.get(parent.id) ?? []), thread]);
    } else {
      roots.push(thread);
    }
  }
  const seen = new Set<string>();
  const node = (thread: T, kind: AgentKind | null): TreeNode<T> => {
    seen.add(thread.id);
    const kids = (childrenOf.get(thread.id) ?? [])
      .filter((child) => !seen.has(child.id))
      .sort(byNewest);
    const children: TreeNode<T>[] = [];
    const workflows = new Map<string, WorkflowGroup<T>>();
    for (const child of kids) {
      const childKind = agentKind(child);
      const childNode = node(child, childKind);
      if (childKind !== "workflow") {
        children.push(childNode);
        continue;
      }
      const label = workflowLabel(child.displayTitle);
      const key = `workflow:${thread.id}:${label}`;
      const group = workflows.get(key) ?? { key, label, nodes: [] };
      group.nodes.push(childNode);
      workflows.set(key, group);
    }
    return { thread, kind, children, workflows: [...workflows.values()] };
  };
  const root = (thread: T) => node(thread, null);

  const pinned = roots
    .filter((thread) => thread.isPinned)
    .sort((a, b) => {
      if (a.pinSortKey !== null && b.pinSortKey !== null) {
        return a.pinSortKey < b.pinSortKey ? -1 : a.pinSortKey > b.pinSortKey ? 1 : 0;
      }
      if (a.pinSortKey !== null) return -1;
      if (b.pinSortKey !== null) return 1;
      return (a.pinnedAt ?? 0) - (b.pinnedAt ?? 0);
    });
  const unpinned = roots.filter((thread) => !thread.isPinned).sort(byNewest);
  const sectionIds = new Set(sections.map((section) => section.id));
  const sectioned = sections.map((section) => ({
    key: section.id,
    label: section.name,
    threads: unpinned.filter((thread) => thread.sectionId === section.id),
  }));
  const loose = unpinned.filter(
    (thread) => thread.sectionId === null || !sectionIds.has(thread.sectionId),
  );

  const layout = {
    pinned: pinned.map(root),
    sections: sectioned.map((group) => ({ key: group.key, label: group.label, nodes: group.threads.map(root) })),
  };
  // Date and status groups are seeded in their own order; project groups keep first-seen
  // order, which is newest activity first.
  const rest = new Map<string, Group<T>>();
  if (options.groupBy === "date") {
    for (const key of BUCKET_ORDER) rest.set(key, { key, label: BUCKET_LABELS[key], nodes: [] });
  } else if (options.groupBy === "status") {
    for (const { key, label } of LANES) rest.set(key, { key, label, nodes: [] });
  }
  for (const item of loose.map(root)) {
    const key =
      options.groupBy === "date"
        ? dateBucket(activityAt(item.thread, now), now)
        : options.groupBy === "status"
          ? laneOf(item)
          : options.labelOf(item.thread);
    const group = rest.get(key) ?? { key, label: key, nodes: [] };
    group.nodes.push(item);
    rest.set(key, group);
  }
  return { ...layout, rest: [...rest.values()].filter((group) => group.nodes.length > 0) };
}

/** A row's status group: the most urgent state among it and everything under it. */
export function laneOf<T extends ListThread>(node: TreeNode<T>): Lane {
  const { needs, failed, running } = summarizeAgents([node]);
  if (needs > 0) return "needs";
  if (failed > 0) return "failed";
  if (running > 0) return "running";
  return node.thread.isUnread ? "unread" : "idle";
}

/** When a thread was put away, and when it comes back; null `until` means "when it has news". */
export interface Snooze {
  at: number;
  until: number | null;
}
/** The fields a snooze reads; bb's PluginSidebarThread satisfies it. */
export interface SnoozeThread extends ListThread {
  experimental_statusChangedAt: number;
}

/**
 * Whether a snoozed row stays put away. It comes back at its time, or early when it or anything
 * under it changed state, got a result or needs you after it was snoozed.
 */
export function isSnoozed<T extends SnoozeThread>(node: TreeNode<T>, snooze: Snooze | undefined, now: number): boolean {
  if (snooze === undefined || (snooze.until !== null && now >= snooze.until)) return false;
  const quiet = ({ thread, ...rest }: TreeNode<T>): boolean =>
    agentState(thread) !== "needs" &&
    Math.max(thread.latestAttentionAt, thread.experimental_statusChangedAt) <= snooze.at &&
    agentNodes({ thread, ...rest }).every(quiet);
  return quiet(node);
}

/**
 * The rows a snooze would hold. An agent goes away with the row it sits under, never alone, and a
 * row is back at once while it or anything under it needs you.
 */
export function snoozable<T extends ListThread>(threads: readonly T[]): Set<string> {
  const { pinned, rest } = buildLayout(threads, [], { now: 0, groupBy: "date", labelOf: () => "" });
  const asks = (node: TreeNode<T>): boolean => agentState(node.thread) === "needs" || agentNodes(node).some(asks);
  return new Set([...pinned, ...rest.flatMap((g) => g.nodes)].filter((node) => !asks(node)).map((node) => node.thread.id));
}

/** Moves snoozed rows, with everything under them, out of their groups; soonest back first. */
export function splitSnoozed<T extends SnoozeThread>(
  layout: Layout<T>,
  snoozes: Readonly<Record<string, Snooze>>,
  now: number,
): { layout: Layout<T>; snoozed: TreeNode<T>[] } {
  const snoozed: TreeNode<T>[] = [];
  const awake = (nodes: TreeNode<T>[]) =>
    nodes.filter((node) => {
      if (!isSnoozed(node, snoozes[node.thread.id], now)) return true;
      snoozed.push(node);
      return false;
    });
  const next: Layout<T> = {
    pinned: awake(layout.pinned),
    sections: layout.sections.map((group) => ({ ...group, nodes: awake(group.nodes) })),
    rest: layout.rest.map((group) => ({ ...group, nodes: awake(group.nodes) })).filter((group) => group.nodes.length > 0),
  };
  const back = (node: TreeNode<T>) => snoozes[node.thread.id]?.until ?? Infinity;
  // Infinity - Infinity is NaN, so rows without a time compare equal explicitly.
  return { layout: next, snoozed: snoozed.sort((a, b) => (back(a) === back(b) ? 0 : back(a) - back(b))) };
}

/** What the snooze menus offer. Days step with setDate, so 09:00 stays 09:00 across DST. */
export function snoozeChoices(now: number): { id: string; label: string; until: number | null }[] {
  const nineIn = (days: number) => {
    const date = new Date(now);
    date.setDate(date.getDate() + days);
    date.setHours(9, 0, 0, 0);
    return date.getTime();
  };
  const toMonday = (8 - new Date(now).getDay()) % 7 || 7;
  return [
    { id: "hour", label: "For 1 hour", until: now + 3_600_000 },
    { id: "tomorrow", label: "Until tomorrow, 09:00", until: nineIn(1) },
    { id: "monday", label: "Until Monday, 09:00", until: nineIn(toMonday) },
    { id: "news", label: "Until it has news", until: null },
  ];
}

/** The words of a search, lower case. */
export const queryTokens = (query: string) => query.toLowerCase().split(/\s+/).filter(Boolean);
/** Whether every word shows up somewhere in the fields (title, project, branch, "#412"). */
export function matchesQuery(tokens: readonly string[], fields: readonly (string | null | undefined)[]): boolean {
  const text = fields.filter(Boolean).join("\n").toLowerCase();
  return tokens.every((token) => text.includes(token));
}

/**
 * The thread to open next: questions first, then failures, then unread results, in list order
 * inside each. From one of them it moves on to the one after it, and wraps around.
 */
export function nextAttention<T extends ListThread>(threads: readonly T[], activeId: string | null): T | null {
  const urgency = (thread: T) => {
    const state = agentState(thread);
    if (state === "needs") return 0;
    // A failure already read has been dealt with.
    if (thread.indicator === "unread-error" || thread.indicator === "queued-failed") return 1;
    return state !== "running" && thread.isUnread ? 2 : 3;
  };
  const queue = [0, 1, 2].flatMap((level) => threads.filter((thread) => urgency(thread) === level));
  const next = queue[(queue.findIndex((thread) => thread.id === activeId) + 1) % queue.length];
  return next === undefined || next.id === activeId ? null : next;
}

/** Where a dragged row can land: among the pins, in a section, or back in the ungrouped rest. */
export type DropTarget =
  | { kind: "pinned"; previousThreadId: string | null; nextThreadId: string | null }
  | { kind: "section"; sectionId: string }
  | { kind: "rest" };
export type DropWrite =
  | { op: "pin" }
  | { op: "unpin" }
  | { op: "section"; sectionId: string | null }
  | { op: "reorder"; previousThreadId: string | null; nextThreadId: string | null };

/** The changes a drop makes, in order; none when the row is already there. */
export function dropWrites(
  thread: { id: string; isPinned: boolean; sectionId: string | null },
  target: DropTarget,
): DropWrite[] {
  if (target.kind === "pinned") {
    const { previousThreadId, nextThreadId } = target;
    // Dropped on its own edge: it stays where it is.
    if (previousThreadId === thread.id || nextThreadId === thread.id) return [];
    const reorder: DropWrite[] =
      previousThreadId === null && nextThreadId === null ? [] : [{ op: "reorder", previousThreadId, nextThreadId }];
    return thread.isPinned ? reorder : [{ op: "pin" }, ...reorder];
  }
  const sectionId = target.kind === "section" ? target.sectionId : null;
  return [
    ...(thread.isPinned ? [{ op: "unpin" } as const] : []),
    ...(thread.sectionId === sectionId ? [] : [{ op: "section", sectionId } as const]),
  ];
}

/**
 * The workflow an agent belongs to, read from bb's default agent title "<workflow> · <n>".
 * shortcut: the sidebar view does not expose the run id, so two runs of one workflow under
 * one thread share a group, and agents given custom titles group as "Workflow agents";
 * group by run if bb adds the run id (pluginMetadata) to PluginSidebarThread.
 */
export function workflowLabel(title: string): string {
  return /^(.+) · \d+$/.exec(title)?.[1] ?? "Workflow agents";
}

/** Everything nested directly under a row: spawned children, forks, then workflow agents. */
export function agentNodes<T>(node: TreeNode<T>): TreeNode<T>[] {
  return [...node.children, ...node.workflows.flatMap((group) => group.nodes)];
}

/** The fields agent status reads; bb's PluginSidebarThread satisfies it. */
export interface AgentThread {
  status: string;
  indicator: string;
  hasPendingInteraction: boolean;
}
export type AgentState = "needs" | "failed" | "running" | "done";

/** One agent's state, in the order a folded parent reports them: needs you, failed, running. */
export function agentState(thread: AgentThread): AgentState {
  if (thread.hasPendingInteraction || thread.indicator === "waiting-for-input") return "needs";
  if (thread.status === "error" || thread.indicator === "unread-error" || thread.indicator === "queued-failed") {
    return "failed";
  }
  return BUSY.has(thread.status) ? "running" : "done";
}

export interface AgentSummary {
  count: number;
  needs: number;
  failed: number;
  running: number;
}

/**
 * Counts the nodes, everything nested under them, and their subagents, plus `own` (the
 * subagents of the row the nodes sit under), so a folded row can report it.
 */
export function summarizeAgents<T extends AgentThread>(
  nodes: readonly TreeNode<T>[],
  subagentsOf: (thread: T) => readonly SubagentState[] = () => [],
  own: readonly SubagentState[] = [],
): AgentSummary {
  const summary: AgentSummary = { count: 0, needs: 0, failed: 0, running: 0 };
  const add = (state: AgentState | SubagentState) => {
    summary.count += 1;
    if (state === "needs" || state === "failed" || state === "running") summary[state] += 1;
  };
  const visit = (node: TreeNode<T>) => {
    add(agentState(node.thread));
    subagentsOf(node.thread).forEach(add);
    agentNodes(node).forEach(visit);
  };
  own.forEach(add);
  nodes.forEach(visit);
  return summary;
}

/**
 * A Claude Code subagent (an Agent tool call) inside a thread. "started" means bb has no
 * task state for it: it never reported one, or it stopped reporting while unfinished.
 */
export type SubagentState = "started" | "running" | "done" | "failed";
export interface Subagent {
  /** The delegation item's id. */
  id: string;
  /** The event that started it; its steps come after. */
  seq: number;
  label: string;
  state: SubagentState;
  startedAt: number;
  steps: number;
  /** Set once finished. */
  durationMs: number | null;
}

/** A thread event, trimmed to the fields subagent tracking reads. */
export interface SubagentEvent {
  seq: number;
  type: string;
  at: number;
  item: {
    type: string;
    id: string;
    label?: string;
    taskType?: string;
    taskStatus?: string;
    parentToolCallId?: string;
    usage?: { toolUses: number; durationMs: number };
  };
}

/**
 * Folds new `item/started` and `item/backgroundTask/completed` events into the subagents
 * known so far, oldest event first. The delegation item completes when a background agent
 * is launched, so state comes from the `local_agent` task Claude Code opens for every
 * subagent (foreground ones too), linked by `parentToolCallId`.
 */
export function foldSubagents(previous: readonly Subagent[], events: readonly SubagentEvent[]): Subagent[] {
  const agents = new Map(previous.map((agent) => [agent.id, { ...agent }]));
  for (const { seq, type, at, item } of events) {
    if (item.type === "delegation") {
      if (type === "item/started" && !agents.has(item.id)) {
        agents.set(item.id, { id: item.id, seq, label: item.label || "Subagent", state: "started", startedAt: at, steps: 0, durationMs: null });
      }
      continue;
    }
    const agent = agents.get(item.parentToolCallId ?? "");
    if (agent === undefined) continue;
    if (item.type !== "backgroundTask") {
      if (type === "item/started") agent.steps += 1;
    } else if (item.taskType === "local_agent") {
      if (type === "item/backgroundTask/completed") {
        // failed, killed or stopped: it did not finish its job.
        agent.state = item.taskStatus === "completed" ? "done" : "failed";
        agent.steps = item.usage?.toolUses ?? agent.steps;
        agent.durationMs = item.usage?.durationMs ?? at - agent.startedAt;
      } else if (agent.state === "started") {
        agent.state = "running";
      }
    }
  }
  return [...agents.values()];
}

/** What a step is, by the item bb stored for it; "tool" for every tool without a kind of its own. */
export type StepKind = "message" | "command" | "read" | "edit" | "image" | "tool";
/** One line of a subagent's trace: a step as bb's timeline names it, or a message it wrote. */
export interface SubagentStep {
  id: string;
  kind: StepKind;
  icon: string;
  /** bb's words for it: "Ran command", "Read file". */
  verb: string;
  /** What it acts on, on one line; a message's Markdown. */
  text: string;
  /** The whole of it when `text` had to leave some out. */
  full: string | null;
  /** What the subagent said a command is for; only its transcript has it. */
  about: string | null;
  state: "running" | "done" | "failed";
  startedAt: number;
  /** Null while it runs, or when bb did not measure it. */
  ms: number | null;
  /** Lines an edit put in and took out; null for any other step. */
  lines: { added: number; removed: number } | null;
  /** The event it was last read from, where an edit's diff is. */
  seq: number;
}
export interface SubagentTrace {
  steps: SubagentStep[];
  /** The message its SubagentHandback call carried. */
  report: string | null;
  /** Where Claude Code keeps its transcript: the session and the agent's own id. */
  sessionId: string | null;
  agentId: string | null;
}
/** A thread event, trimmed to the fields a subagent's trace reads. */
export interface TraceEvent {
  seq: number;
  type: string;
  at: number;
  sessionId?: string;
  item: {
    type: string;
    id: string;
    parentToolCallId?: string;
    status?: string;
    text?: string;
    tool?: string;
    familyId?: string;
    taskType?: string;
    arguments?: Record<string, unknown>;
    command?: string;
    path?: string;
    changes?: { path: string; diff?: string }[];
    presentation?: { label?: { pending?: string; completed?: string }; title?: string; detail?: string; icon?: { glyph?: string } };
  };
}
/** A step as bb's timeline names it: the verb, what it acts on, and that on one line. */
function stepWords(item: TraceEvent["item"], done: boolean): { verb: string; what: string; line: string } {
  const label = item.presentation?.label;
  const verb = (done ? label?.completed : label?.pending) ?? label?.completed ?? item.tool ?? item.type;
  const what = (item.presentation?.title ?? item.presentation?.detail ?? "").trim();
  return { verb, what, line: what.split("\n", 1)[0]! };
}

/** What a running thread is doing, from the last thing it started; null when that says nothing. */
export function currentStep(item: TraceEvent["item"]): string | null {
  if (item.type === "reasoning") return "Thinking";
  if (item.type === "agentMessage") return "Writing a reply";
  if (item.presentation === undefined) return null;
  const { verb, line } = stepWords(item, false);
  // "Running npm test": a sidebar row has no room to say it is a command.
  return `${verb.replace(/^Running command$/, "Running")} ${line}`.trim().slice(0, 200);
}

/** The changed lines of a diff, without its "---" and "+++" header. */
function changedLines(diff: string): string[] {
  const lines = diff.replace(/\n$/, "").split("\n");
  return lines[0]!.startsWith("--- ") && lines[1]?.startsWith("+++ ") ? lines.slice(2) : lines;
}
function countLines(changes: readonly { diff?: string }[]): { added: number; removed: number } {
  const lines = changes.flatMap(({ diff }) => (diff ? changedLines(diff) : []));
  const count = (sign: string) => lines.filter((line) => line.startsWith(sign)).length;
  return { added: count("+"), removed: count("-") };
}

/**
 * A stored edit as a patch a diff viewer can read. Claude Code's edits come as the lines taken out
 * and put in, with no "@@" line to say where: they get one, and `placed` says its numbers mean nothing.
 */
export function asPatch(diff: string): { patch: string; placed: boolean } {
  if (/^@@ /m.test(diff)) return { patch: diff, placed: true };
  const body = changedLines(diff);
  const before = body.filter((line) => !line.startsWith("+")).length;
  const after = body.filter((line) => !line.startsWith("-")).length;
  const lines = diff.replace(/\n$/, "").split("\n");
  const head = lines.slice(0, lines.length - body.length);
  // Of a new file every line is there, so its numbers are right.
  return { patch: `${[...head, `@@ -${Math.min(1, before)},${before} +${Math.min(1, after)},${after} @@`, ...body].join("\n")}\n`, placed: head[0] === "--- /dev/null" };
}

const OUTPUT_CAP = 20_000;
/** What a command printed, as plain text. Of a long one the end, where its errors are. */
export function outputTail(output: string): { text: string; cut: boolean } {
  // Colours and cursor moves, for a terminal.
  const text = output.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").trimEnd();
  if (text.length <= OUTPUT_CAP) return { text, cut: false };
  const from = text.length - OUTPUT_CAP;
  const line = text.indexOf("\n", from);
  return { text: text.slice(line === -1 ? from : line + 1), cut: true };
}

export const EMPTY_TRACE: SubagentTrace = { steps: [], report: null, sessionId: null, agentId: null };
/** A tool's input on one line: its plain values, "id: 12 · open: true". */
export function inputLine(input: Record<string, unknown>): string {
  return Object.entries(input)
    .filter(([, value]) => ["string", "number", "boolean"].includes(typeof value) && value !== "")
    .map(([name, value]) => `${name}: ${String(value).replace(/\s+/g, " ").slice(0, 120)}`)
    .join(" · ");
}
/** What a tool was given, or gave back, as text to read: JSON is indented, also when it comes as one string. */
export function readable(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") return JSON.stringify(value, null, 2);
  if (!/^\s*[[{]/.test(value)) return value;
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return value;
  }
}
/** The most of a command, path or title a trace keeps. */
export const FULL_CAP = 2000;
const LINE_CAP = 300;
/** The whole of a step as a trace keeps it. */
export const wholeOf = (what: string) => (what.trim().length > FULL_CAP ? `${what.trim().slice(0, FULL_CAP)}…` : what.trim());
const STEP_KINDS: Record<string, StepKind> = { commandExecution: "command", fileRead: "read", fileChange: "edit", imageView: "image" };
/** "cd somewhere && " opens most of an agent's commands and says nothing about them. */
const CD_FIRST = /^cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)\s*&&\s*/;

/**
 * Folds `item/started` and `item/completed` events into the trace of subagent `id`: its
 * direct steps (keyed by item, so a completion updates the line its start drew), its
 * messages, and its handback report. Reasoning, its task, and other subagents' items are skipped.
 */
export function foldSubagentTrace(previous: SubagentTrace, id: string, events: readonly TraceEvent[]): SubagentTrace {
  const steps = new Map(previous.steps.map((step) => [step.id, step]));
  let { report, sessionId, agentId } = previous;
  for (const { seq, type, at, sessionId: session, item } of events) {
    if (item.parentToolCallId !== id || item.type === "reasoning") continue;
    if (item.type === "backgroundTask") {
      if (item.taskType === "local_agent") {
        agentId = item.familyId ?? agentId;
        sessionId = session ?? sessionId;
      }
      continue;
    }
    if (item.type === "toolCall" && item.tool === "SubagentHandback") {
      if (typeof item.arguments?.message === "string") report = item.arguments.message;
      continue;
    }
    if (item.type === "agentMessage") {
      if (item.text) steps.set(item.id, { id: item.id, kind: "message", icon: "MessageSquare", verb: "", text: item.text, full: null, about: null, state: "done", startedAt: at, ms: null, lines: null, seq });
      continue;
    }
    const done = type === "item/completed";
    const kind = STEP_KINDS[item.type] ?? "tool";
    const { verb, what } = stepWords(item, done);
    const path = item.path ?? item.changes?.[0]?.path;
    const whole = wholeOf(item.command ?? path ?? (what || inputLine(item.arguments ?? {})));
    const short = item.command === undefined ? what || (path === undefined ? whole : whole.slice(whole.lastIndexOf("/") + 1)) : whole.replace(CD_FIRST, "");
    const text = short.split("\n", 1)[0]!.slice(0, LINE_CAP);
    const started = steps.get(item.id)?.startedAt;
    steps.set(item.id, {
      id: item.id,
      kind,
      // bb stores no words or icon for an image it looked at.
      icon: item.presentation?.icon?.glyph ?? (kind === "image" ? "Eye" : "Wrench"),
      verb: kind === "image" ? "Viewed image" : verb,
      text,
      full: text === whole ? null : whole,
      about: null,
      state: !done ? "running" : item.status === "failed" || item.status === "error" ? "failed" : "done",
      startedAt: started ?? at,
      // bb stores both ends of an image view at once: 0 is not a time it took.
      ms: (done && started !== undefined && at - started) || null,
      lines: kind === "edit" ? countLines(item.changes ?? []) : null,
      seq,
    });
  }
  return { steps: [...steps.values()], report, sessionId, agentId };
}

/** A finished subagent with no handback reported in its last message; that message moves out of the steps. */
export function withReport(trace: SubagentTrace, finished: boolean): SubagentTrace {
  if (trace.report !== null || !finished) return trace;
  const last = [...trace.steps].reverse().find((step) => step.kind === "message");
  return last ? { ...trace, report: last.text, steps: trace.steps.filter((step) => step !== last) } : trace;
}

/** Steps as chapters: what the subagent said, and what it did after saying it. Null: it said nothing first. */
export interface StepChapter {
  id: string;
  message: SubagentStep | null;
  steps: SubagentStep[];
}
export function chaptersOf(steps: readonly SubagentStep[]): StepChapter[] {
  const chapters: StepChapter[] = [];
  for (const step of steps) {
    if (step.kind === "message") chapters.push({ id: step.id, message: step, steps: [] });
    else if (chapters.length === 0) chapters.push({ id: step.id, message: null, steps: [step] });
    else chapters[chapters.length - 1]!.steps.push(step);
  }
  return chapters;
}

/** Which of a subagent's steps to show. No `kinds` is every kind; the rest narrows those. */
export interface StepFilter {
  kinds: readonly StepKind[];
  failed: boolean;
  slow: boolean;
  query: string;
}
export const ALL_STEPS: StepFilter = { kinds: [], failed: false, slow: false, query: "" };
/** About one step in ten takes longer. */
export const SLOW_MS = 10_000;
export function isFiltering({ kinds, failed, slow, query }: StepFilter): boolean {
  return kinds.length > 0 || failed || slow || query.trim() !== "";
}
export function matchesStep(step: SubagentStep, { kinds, failed, slow, query }: StepFilter): boolean {
  return (
    (kinds.length === 0 || kinds.includes(step.kind)) &&
    (!failed || step.state === "failed") &&
    (!slow || (step.ms ?? 0) >= SLOW_MS) &&
    matchesQuery(queryTokens(query), [step.about, step.verb, step.text, step.full])
  );
}

/** A file a subagent changed, with every edit of it that worked, oldest first. */
export interface ChangedFile {
  path: string;
  edits: SubagentStep[];
  added: number;
  removed: number;
}
export function changedFilesOf(steps: readonly SubagentStep[]): ChangedFile[] {
  const files = new Map<string, ChangedFile>();
  for (const step of steps) {
    if (step.kind !== "edit" || step.state !== "done") continue;
    const path = step.full ?? step.text;
    const file = files.get(path) ?? { path, edits: [], added: 0, removed: 0 };
    files.set(path, file);
    file.edits.push(step);
    file.added += step.lines?.added ?? 0;
    file.removed += step.lines?.removed ?? 0;
  }
  return [...files.values()];
}

/** What a part of a report or prompt is about. */
export type DocTopic = "lead" | "tasks" | "decide" | "checks" | "files" | "images" | "names" | "rules" | "answer" | "notes" | "speed" | "other";
export interface DocSection {
  /** Null for what stands before the first heading. */
  title: string | null;
  topic: DocTopic;
  body: string;
}
/** By words in the heading, the first that fits: "Verify (all must pass for your files)" is about checks. */
const TOPICS: readonly (readonly [DocTopic, RegExp])[] = [
  ["decide", /\b(decid|decision|question|your call|for you\b)/i],
  ["checks", /\b(check|verif|tests?\b|testing|validat)/i],
  ["images", /\b(screen|shots?\b|images?\b|pictures?\b)/i],
  ["files", /\bfiles?\b/i],
  ["answer", /\b(report back|reply|respond|return|deliver)/i],
  ["rules", /\b(rules?|constraints?|do not|don't|never|must)\b/i],
  ["notes", /\b(notes?|unclear|risks?|caveats?|skipped|not done|left|guess|issues?|problems?)/i],
  ["speed", /\b(timings?|performance|speed|benchmark)/i],
  ["lead", /\b(summary|tl;?dr|in short|outcome|goal|context|background|overview)\b/i],
  ["names", /\b(props?|signatures?|api|descriptions?|schema)\b/i],
  ["tasks", /\b(tasks?|steps|plan|build|built|work|does|did|done|changes?|changed|fix|fixed|fixes|implement\w*|what|how)\b/i],
];
/** What opens a part: a heading, else a line that starts bold, else a short "Label:" on its own. */
const OPENERS = [/^(#{1,6})\s+(.+?)\s*#*$/, /^()\*\*([^*]{2,90}?):?\*\*:?\s*(.*)$/, /^()([A-Z][^.:|`]{1,60}):$/];

/** Which lines are in a code block, its fences too. */
function codeLines(lines: readonly string[]): boolean[] {
  let fence = "";
  return lines.map((line) => {
    const edge = /^\s*(```|~~~)/.exec(line)?.[1];
    if (!edge) return fence !== "";
    if (fence === "") fence = edge;
    else if (fence === edge) fence = "";
    return true;
  });
}

/** A report or prompt as the parts it was written in. Nothing is left out; a text without parts is one. */
export function sectionsOf(text: string): DocSection[] {
  const lines = text.trim().split("\n");
  if (lines[0] === "") return [];
  const code = codeLines(lines);
  const found = OPENERS.map((opener, kind) =>
    lines.flatMap((line, at) => {
      // Bold or a colon opens a part only where a paragraph starts.
      const match = code[at] || (kind > 0 && at > 0 && lines[at - 1]!.trim() !== "") ? null : opener.exec(line);
      return match ? [{ at, level: match[1]!.length, title: match[2]!.replace(/\*\*|`/g, ""), rest: match[3] ?? "" }] : [];
    }),
  );
  const openers = found.find((some) => some.length > 1) ?? found.find((some) => some.length > 0) ?? [];
  // The parts are the headings of the first level there are several of; deeper ones stay in their text.
  const level = Math.min(...openers.map((opener) => opener.level).filter((one, _, all) => all.length === 1 || all.filter((other) => other === one).length > 1), 6);
  const starts = openers.filter((opener) => opener.level <= level);
  const sections: DocSection[] = [];
  const before = lines.slice(0, starts[0]?.at ?? lines.length).join("\n").trim();
  if (before) {
    const [, , title = null] = OPENERS[0]!.exec(before.split("\n", 1)[0]!) ?? [];
    sections.push({ title, topic: "lead", body: title === null ? before : before.slice(before.indexOf("\n") + 1 || before.length).trim() });
  }
  starts.forEach(({ at, level: own, title, rest }, i) => {
    const bare = title.replace(/\([^)]*\)|"[^"]*"/g, "");
    const topic = i === 0 && !before && own < level ? "lead" : (TOPICS.find(([, words]) => words.test(bare))?.[0] ?? "other");
    sections.push({ title, topic, body: [rest, ...lines.slice(at + 1, starts[i + 1]?.at)].join("\n").trim() });
  });
  return sections;
}

export type DocVerdict = "done" | "partly" | "not";
export interface DocItem {
  /** Its number in a numbered list. */
  number: string | null;
  /** What it says of itself in its first, bold words ("**Treemap: done.**"), or by its mark. Never guessed from its text. */
  verdict: DocVerdict | null;
  text: string;
}
export type DocBlock = { kind: "text"; text: string } | { kind: "list"; items: DocItem[] };
const VERDICTS: readonly (readonly [DocVerdict, RegExp])[] = [
  ["not", /^❌|^\*\*[^*]+?[:–—]\s*(?:not (?:done|started)|missing|skipped|failed|blocked)\b/i],
  ["partly", /^⚠|^\*\*[^*]+?[:–—]\s*(?:partial|partly|mostly)/i],
  ["done", /^✅|^\[x\] |^\*\*[^*]+?[:–—]\s*(?:done|completed?|fixed|passe[sd]|ok)\b/i],
];
/** A part's text as its lists, an item each with all that is under it, and what stands between them. */
export function blocksOf(body: string): DocBlock[] {
  const lines = body.split("\n");
  const code = codeLines(lines);
  const blocks: DocBlock[] = [];
  /** How far an item's own text is indented; 0 outside a list. */
  let inset = 0;
  lines.forEach((line, i) => {
    const last = blocks[blocks.length - 1];
    const item = code[i] ? null : /^(?:[-*+]|(\d{1,3})[.)])\s+(?=\S)/.exec(line);
    if (item) {
      const text = line.slice(item[0].length);
      const verdict = VERDICTS.find(([, words]) => words.test(text))?.[0] ?? null;
      const entry = { number: item[1] ?? null, verdict, text: text.replace(/^\[x\] /i, "") };
      if (last?.kind === "list") last.items.push(entry);
      else blocks.push({ kind: "list", items: [entry] });
      inset = item[0].length;
    } else if (last?.kind === "list" && (line.trim() === "" || /^\s{2,}/.test(line))) {
      last.items[last.items.length - 1]!.text += `\n${line.replace(new RegExp(`^\\s{0,${inset}}`), "")}`;
    } else if (last?.kind === "text") last.text += `\n${line}`;
    else blocks.push({ kind: "text", text: line });
  });
  return blocks
    .map((block) => (block.kind === "text" ? { ...block, text: block.text.trim() } : { ...block, items: block.items.map((item) => ({ ...item, text: item.text.trim() })) }))
    .filter((block) => block.kind === "list" || block.text !== "");
}

/** Each line outside code blocks, with a backslash before the signs outside `code` that Markdown is not to take for its own. */
function keepSigns(text: string, signs: RegExp, end = ""): string {
  const lines = text.split("\n");
  const code = codeLines(lines);
  return lines
    .map((line, i) => {
      if (code[i] || line.trim() === "") return line;
      const [, mark = "", rest = ""] = /^(\s*(?:[-*+]\s+|>\s*)?)(.*)$/.exec(line)!;
      const parts = rest.split(/(`+[^`]*`+)/).map((part, j) => (j % 2 === 1 ? part : part.replace(signs, "\\$&")));
      return mark + parts.join("") + end;
    })
    .join("\n");
}
/** A report's Markdown with words like "<name>" kept: they would be dropped as unknown HTML tags. */
export const withTags = (text: string) => keepSigns(text, /<(?!br\s*\/?>|https?:|mailto:)/g);
/** A prompt as Markdown that looks as it was typed: its lines stay lines, and "kit.*, app.*", "<name>", "~46", "a\.b", "$a$", "f[i](j)" and "__tests__" stay whole. */
export const asTyped = (text: string) => keepSigns(text, /[<~\\&$]|\[(?=[^\]]*\]\((?!https?:))|(?<!\*)\*(?!\*)|(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])/g, "  ");

/** The images a text names, by file name and in that order, among those the subagent looked at: its last look at each. */
export function imagesNamedIn(text: string, steps: readonly SubagentStep[]): SubagentStep[] {
  const seen = new Map(steps.filter((step) => step.kind === "image").map((step) => [step.full ?? step.text, step]));
  const named = [...seen.values()].map((step) => ({ step, at: text.search(new RegExp(`(?<![\\w-])${step.text.replace(/[^\w\s]/g, "\\$&")}`)) }));
  return named.filter(({ at }) => at !== -1).sort((a, b) => a.at - b.at).map(({ step }) => step);
}

/** The prompt in a line of a Claude Code transcript: the user message that started the agent; null in a line without a message. */
export function promptOfLine(line: string): string | null {
  try {
    const content = (JSON.parse(line) as { message?: { content?: unknown } }).message?.content;
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return null;
    const text = content
      .map((part: { type?: unknown; text?: unknown }) => (part?.type === "text" && typeof part.text === "string" ? part.text : ""))
      .filter(Boolean)
      .join("\n")
      .trim();
    return text || null;
  } catch {
    return null;
  }
}

/** The model of a transcript line written by the assistant; null for any other line. */
export function modelOfLine(line: string): string | null {
  if (!line.includes('"assistant"')) return null;
  try {
    const entry = JSON.parse(line) as { type?: unknown; message?: { role?: unknown; model?: unknown } };
    const model = entry.message?.model;
    return (entry.type === "assistant" || entry.message?.role === "assistant") && typeof model === "string" && model !== "" ? model : null;
  } catch {
    return null;
  }
}

/** The commands in a transcript line, each with what the agent said it is for. */
export function commandsOfLine(line: string): { command: string; about: string }[] {
  if (!line.includes('"Bash"')) return [];
  try {
    const content = (JSON.parse(line) as { message?: { content?: unknown } }).message?.content;
    if (!Array.isArray(content)) return [];
    return content.flatMap((part: { type?: unknown; name?: unknown; input?: { command?: unknown; description?: unknown } }) => {
      const { command, description } = part?.input ?? {};
      return part?.type === "tool_use" && part.name === "Bash" && typeof command === "string" && typeof description === "string" && description.trim() !== ""
        ? [{ command, about: description.trim() }]
        : [];
    });
  } catch {
    return [];
  }
}

/** How far bb's time of a look and the transcript's may be apart: they are milliseconds, and a retake of the same shot takes longer. */
const SAME_LOOK_MS = 5_000;
/**
 * The image a subagent got when it looked at `path` at `at`, from the lines of its transcript, which
 * keeps it whatever became of the file.
 */
export async function seenImage(lines: AsyncIterable<string> | Iterable<string>, path: string, at: number): Promise<{ type: string; data: string } | null> {
  const quoted = JSON.stringify(path);
  let look: string | null = null;
  let apart = SAME_LOOK_MS;
  let image: { type: string; data: string } | null = null;
  for await (const line of lines) {
    // Parsed only when it can matter: these lines are long.
    if (!line.includes(quoted) && !(look !== null && line.includes(look))) continue;
    try {
      const entry = JSON.parse(line) as { timestamp?: string; message?: { content?: unknown } };
      const content = entry.message?.content;
      if (!Array.isArray(content)) continue;
      for (const part of content) {
        if (part?.type === "tool_use" && part.input?.file_path === path) {
          const off = Math.abs(Date.parse(entry.timestamp ?? "") - at);
          if (off < apart) [apart, look, image] = [off, String(part.id), null];
        } else if (part?.type === "tool_result" && part.tool_use_id === look && Array.isArray(part.content)) {
          const source = part.content.find((one: { type?: unknown }) => one?.type === "image")?.source;
          if (typeof source?.data === "string") image = { type: String(source.media_type), data: source.data };
        }
      }
    } catch {
      // Its last line may still be being written.
    }
  }
  return image;
}

const PIPE_FROM = 80;
/**
 * A shell command with one part per line, to be read: a new line after each "&&", "||" and ";", and
 * after the pipes of a long part. Only space is changed, and nothing in quotes, brackets or heredocs.
 */
export function layOutCommand(command: string): string {
  const parts: { text: string; op: string }[] = [];
  let text = "";
  let quote = "";
  let depth = 0;
  /** The ends of the heredocs whose text starts on the next line. */
  const ends: string[] = [];
  for (let i = 0; i < command.length; ) {
    const rest = command.slice(i, i + 200);
    let take = 1;
    const heredoc = quote === "'" || quote === "`" ? null : /^<<-?\s*(["']?)([A-Za-z_]\w*)\1/.exec(rest);
    // A heredoc's text starts on the next line, so its own line stays one.
    const op = quote === "" && depth === 0 && ends.length === 0 ? /^(?:;;|&&|\|\||\|&?|;)/.exec(rest)?.[0] : undefined;
    const char = command[i]!;
    if (heredoc && command[i - 1] !== "<") {
      ends.push(heredoc[2]!);
      take = heredoc[0].length;
    } else if (char === "\n" && ends.length > 0) {
      const from = i;
      for (const end of ends.splice(0)) {
        const close = new RegExp(`\\n\\s*${end}(?=\\n|$)`, "g");
        close.lastIndex = i;
        i = close.exec(command) ? close.lastIndex : command.length;
      }
      text += command.slice(from, i);
      continue;
    } else if (char === "\\" && quote !== "'") take = 2;
    else if (quote) quote = char === quote ? "" : quote;
    else if (char === '"' || char === "'" || char === "`") quote = char;
    else if (char === "#" && /^$|\s/.test(command[i - 1] ?? "")) take = /^[^\n]*/.exec(command.slice(i))![0].length;
    else if (char === "(") depth++;
    else if (char === ")") depth = Math.max(0, depth - 1);
    else if (op === ";;") take = 2;
    else if (op && command[i - 1] !== ">") {
      const space = /^[ \t]*/.exec(command.slice(i + op.length))![0].length;
      const next = command.slice(i + op.length + space, i + op.length + space + 6);
      // "for x in y; do" and "if x; then" read as one line, and a line that ends here already has its end.
      if (next !== "" && !next.startsWith("\n") && !(op === ";" && /^(?:do|then)\b/.test(next))) {
        parts.push({ text, op });
        text = "";
        i += op.length + space;
        continue;
      }
      take = op.length;
    }
    text += command.slice(i, i + take);
    i += take;
  }
  parts.push({ text, op: "" });
  let out = "";
  for (let from = 0; from < parts.length; ) {
    let to = from;
    while (parts[to]!.op.startsWith("|") && parts[to]!.op !== "||") to++;
    const piped = parts.slice(from, to + 1);
    const long = piped.reduce((n, part) => n + part.text.length, 0) > PIPE_FROM;
    out += piped.map((part, i) => part.text + part.op + (i < piped.length - 1 ? (long ? "\n  " : " ") : part.op && "\n")).join("");
    from = to + 1;
  }
  return out;
}

/** Whether a thread can have a subagent working: its turn runs, or bb counts a background agent. */
export function subagentsCanRun(thread: { status: string; activity: { backgroundAgents: number } }): boolean {
  return BUSY.has(thread.status) || thread.activity.backgroundAgents > 0;
}

/** What to show: a task bb never saw finish counts as running only while its thread can run it. */
export function shownSubagentState(agent: Subagent, canRun: boolean): SubagentState {
  return agent.state === "running" && !canRun ? "started" : agent.state;
}

/** "42s", "14m", "1h 5m". */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** Down to the second, for a step or a run you watch: "0.4s", "42s", "14m 05s", "1h 05m". */
export function formatTook(ms: number): string {
  if (ms < 9_950) return `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const two = (n: number) => String(n).padStart(2, "0");
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${two(s % 60)}s` : `${Math.floor(m / 60)}h ${two(m % 60)}m`;
}

/** How long ago, as one short unit for a row's right edge: now, 4m, 3h, 2d, 5w, 1y. */
export function formatAge(ms: number): string {
  const m = Math.floor(Math.max(0, ms) / 60_000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d`;
  return d < 365 ? `${Math.floor(d / 7)}w` : `${Math.floor(d / 365)}y`;
}

/** The pill at a row's right edge: elapsed time while running, the local time it began otherwise. */
export type BadgeTone = "running" | "warning" | "pending" | "error" | "success";
export interface RowBadge {
  tone: BadgeTone;
  label: string;
}
/** The fields a row badge reads; bb's PluginSidebarThread satisfies it. */
export interface BadgeThread {
  status: string;
  runtimeStatus: string;
  indicator: string;
  hasPendingInteraction: boolean;
  isUnread: boolean;
}
const RUNTIME_BADGES: Record<string, RowBadge> = {
  "waiting-for-host": { tone: "warning", label: "Waiting for host" },
  provisioning: { tone: "pending", label: "Provisioning" },
  pending: { tone: "pending", label: "Queued" },
  starting: { tone: "pending", label: "Starting" },
  stopping: { tone: "pending", label: "Stopping" },
  active: { tone: "running", label: "Running" },
  error: { tone: "error", label: "Error" },
};

/** Null for an idle thread already read: its row keeps the activity age. */
export function rowBadge(thread: BadgeThread): RowBadge | null {
  // A thread blocked on the user is still "active", so this comes first.
  if (thread.hasPendingInteraction || thread.indicator === "waiting-for-input") {
    return { tone: "warning", label: "Waiting for input" };
  }
  // An unknown (newer) runtime status reads as the thread's own status.
  const runtime = RUNTIME_BADGES[thread.runtimeStatus] ?? RUNTIME_BADGES[thread.status];
  if (runtime) return runtime;
  if (thread.indicator === "unread-error" || thread.indicator === "queued-failed") {
    return { tone: "error", label: "Failed" };
  }
  return thread.isUnread ? { tone: "success", label: "Finished, not read yet" } : null;
}

/**
 * When a thread entered its current badge: a change seen here counts from now, and a thread
 * first seen in a state counts from its last status change (a turn's start while running).
 * Waiting for input is not a status change, so one first seen waiting counts from its turn's start.
 */
export function badgeSince(
  seen: Map<string, { state: string; at: number }>,
  thread: { id: string; experimental_statusChangedAt: number },
  badge: RowBadge | null,
  now: number,
): number {
  const state = badge?.label ?? "";
  const last = seen.get(thread.id);
  const at = last?.state === state ? last.at : last ? now : thread.experimental_statusChangedAt;
  seen.set(thread.id, { state, at });
  return at;
}

const CLOCK = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
/** Local time as "Nov 15, 01:09", or just "01:09" when that is today. */
export function formatClock(at: number, now = Date.now()): string {
  const text = CLOCK.format(at);
  return new Date(at).toDateString() === new Date(now).toDateString() ? text.slice(-5) : text;
}

/** The fold key of a row that has agents under it. */
export const foldKey = (threadId: string) => `thread:${threadId}`;

/** The fold keys to open so the thread shows, or null when it is not in `nodes`. */
export function foldPathTo<T extends { id: string }>(nodes: readonly TreeNode<T>[], id: string): string[] | null {
  for (const node of nodes) {
    if (node.thread.id === id) return [];
    const inChild = foldPathTo(node.children, id);
    if (inChild) return [foldKey(node.thread.id), ...inChild];
    for (const group of node.workflows) {
      const inGroup = foldPathTo(group.nodes, id);
      if (inGroup) return [foldKey(node.thread.id), group.key, ...inGroup];
    }
  }
  return null;
}

/** A thread event's item, trimmed to the fields repo detection reads. */
export interface ActivityItem {
  type: string;
  path?: string;
  command?: string;
  changes?: readonly { path: string }[];
}

const WRITE_WEIGHT = 5;
const CD_WEIGHT = 3;
const MENTION_WEIGHT = 1;

/**
 * Which folder directly under `root` a thread worked in, for threads started
 * in a folder that holds many repos. Edits count most, then `cd` into a
 * folder, then any other path mention; a tie goes to the most recent.
 * `items` is newest first.
 * shortcut: only absolute paths count (relative `cd repo` is missed); add cwd
 * tracking if threads that only use relative paths show the wrong repo.
 */
export function inferRepo(items: readonly ActivityItem[], root: string): string | null {
  const base = root.replace(/\/+$/, "");
  if (base === "") return null;
  const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const mention = new RegExp(`${escaped}/([^/\\s"'\`;|&)<>]+)`, "g");
  const cd = new RegExp(`\\bcd\\s+["']?${escaped}/([^/\\s"'\`;|&)<>]+)`, "g");
  const scores = new Map<string, { score: number; newest: number }>();
  const add = (segment: string, weight: number, index: number) => {
    if (segment.startsWith(".") || segment === "node_modules") return;
    const entry = scores.get(segment) ?? { score: 0, newest: index };
    entry.score += weight;
    entry.newest = Math.min(entry.newest, index);
    scores.set(segment, entry);
  };
  const segmentOf = (path: string) =>
    path.startsWith(`${base}/`) ? path.slice(base.length + 1).split("/")[0] : undefined;

  items.forEach((item, index) => {
    for (const change of item.changes ?? []) {
      const segment = segmentOf(change.path);
      if (segment) add(segment, WRITE_WEIGHT, index);
    }
    if (item.path) {
      const segment = segmentOf(item.path);
      if (segment) add(segment, MENTION_WEIGHT, index);
    }
    if (item.command) {
      for (const match of item.command.matchAll(cd)) add(match[1]!, CD_WEIGHT - MENTION_WEIGHT, index);
      for (const match of item.command.matchAll(mention)) add(match[1]!, MENTION_WEIGHT, index);
    }
  });

  let best: { segment: string; score: number; newest: number } | null = null;
  for (const [segment, entry] of scores) {
    if (
      best === null ||
      entry.score > best.score ||
      (entry.score === best.score && entry.newest < best.newest)
    ) {
      best = { segment, ...entry };
    }
  }
  return best?.segment ?? null;
}

/** The key for a thread's repo lookup: it changes when a turn starts or ends. */
export function repoKey(thread: { id: string; latestAttentionAt: number; status: string }): string {
  return `${thread.id}@${thread.latestAttentionAt}:${thread.status}`;
}
export function threadIdOfRepoKey(key: string): string {
  return key.split("@")[0]!;
}

// `gh pr create` run as a command: at the start, or after a shell separator and optional
// VAR=value prefixes. A mention inside quotes (a grep, a test fixture) does not count.
const GH_PR_CREATE = /(?:^|&&|\|\||[;|\n(])\s*(?:\w+=\S+\s+)*gh\s+pr\s+create\b/;
// gh prints the new PR's link on a line of its own.
const PR_URL_LINE = /^\s*(https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+)\s*$/gm;

/** A finished command from a thread's history, trimmed to what PR detection reads. */
export interface CommandResult {
  command?: string;
  aggregatedOutput?: string | null;
}

/**
 * The PR links printed by the thread's `gh pr create` commands, oldest first, no repeats.
 * shortcut: PRs opened another way (GitHub API, MCP tool, web) are missed; read those
 * tools' results too if threads start creating PRs through them.
 */
export function createdPrUrls(results: readonly CommandResult[]): string[] {
  const urls: string[] = [];
  for (const result of results) {
    if (!result.command || !GH_PR_CREATE.test(result.command)) continue;
    for (const match of result.aggregatedOutput?.matchAll(PR_URL_LINE) ?? []) {
      if (!urls.includes(match[1]!)) urls.push(match[1]!);
    }
  }
  return urls;
}

const PR_LINK = /https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)/g;

/**
 * The PR links in the user's own messages (a link pasted to ask about or review it, or a
 * thread started from a PR), oldest first, no repeats. A deep link (/files, #discussion_r…)
 * counts as its PR.
 */
export function linkedPrUrls(texts: readonly string[]): string[] {
  const urls: string[] = [];
  for (const text of texts) {
    for (const [, owner, repo, number] of text.matchAll(PR_LINK)) {
      const url = `https://github.com/${owner}/${repo}/pull/${number}`;
      if (!urls.includes(url)) urls.push(url);
    }
  }
  return urls;
}

export function parsePrUrl(url: string): { owner: string; repo: string; number: number } | null {
  const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)$/.exec(url);
  return match ? { owner: match[1]!, repo: match[2]!, number: Number(match[3]) } : null;
}

/** The fields the GitHub GraphQL lookup in server.ts asks for on each pull request. */
export interface RawPullRequest {
  number: number;
  title: string;
  url: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  isDraft: boolean;
  headRefName?: string;
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  additions: number;
  deletions: number;
  reviewDecision?: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
  comments?: { totalCount: number };
  reviewThreads?: { totalCount: number; nodes: { isResolved: boolean }[] };
  commits: {
    nodes: {
      commit: {
        statusCheckRollup: {
          state: string;
          contexts?: {
            checkRunCountsByState?: { state: string; count: number }[] | null;
            statusContextCountsByState?: { state: string; count: number }[] | null;
          };
        } | null;
      };
    }[];
  };
}

const FAILED_CHECKS = new Set(["FAILURE", "ERROR", "TIMED_OUT", "STARTUP_FAILURE", "ACTION_REQUIRED", "CANCELLED"]);
const PENDING_CHECKS = new Set(["IN_PROGRESS", "PENDING", "QUEUED", "WAITING", "EXPECTED"]);
const REVIEW_STATES: Record<string, string> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes_requested",
  REVIEW_REQUIRED: "review_required",
};

const CHECK_STATES: Record<string, string> = {
  SUCCESS: "passing",
  FAILURE: "failing",
  ERROR: "failing",
  PENDING: "pending",
  EXPECTED: "pending",
};

/** GitHub's answer as the badge's shape; `raw` null means GitHub could not be asked. */
export function toPullRequest(url: string, raw: RawPullRequest | null): PullRequest {
  if (raw === null) {
    return { number: parsePrUrl(url)?.number ?? 0, title: url, url, state: "unknown", checks: { state: "unknown" } };
  }
  const status = raw.commits.nodes[0]?.commit.statusCheckRollup;
  const rollup = status?.state;
  const counts = [...(status?.contexts?.checkRunCountsByState ?? []), ...(status?.contexts?.statusContextCountsByState ?? [])];
  const sum = (match: (state: string) => boolean) =>
    counts.reduce((n, c) => (match(c.state) ? n + c.count : n), 0);
  return {
    number: raw.number,
    title: raw.title,
    url: raw.url,
    headRefName: raw.headRefName,
    state: raw.state === "MERGED" ? "merged" : raw.state === "CLOSED" ? "closed" : raw.isDraft ? "draft" : "open",
    checks: {
      state: rollup ? (CHECK_STATES[rollup] ?? "unknown") : "no_checks",
      passedCount: sum((s) => s === "SUCCESS"),
      failedCount: sum((s) => FAILED_CHECKS.has(s)),
      pendingCount: sum((s) => PENDING_CHECKS.has(s)),
    },
    review: { state: REVIEW_STATES[raw.reviewDecision ?? ""] ?? "none" },
    comments: {
      total: (raw.comments?.totalCount ?? 0) + (raw.reviewThreads?.totalCount ?? 0),
      unresolved: raw.reviewThreads?.nodes.filter((thread) => !thread.isResolved).length ?? 0,
    },
    mergeability: { state: raw.mergeable === "CONFLICTING" ? "conflicts" : "mergeable" },
    additions: raw.additions,
    deletions: raw.deletions,
  };
}

export type PrTone = "good" | "bad" | "wait" | "quiet";
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Where a PR stands, in a few words: what stops it first, else what it waits for. */
export function prVerdict(pr: PullRequest): { tone: PrTone; text: string } {
  if (pr.state === "merged") return { tone: "quiet", text: "Merged" };
  if (pr.state === "closed") return { tone: "quiet", text: "Closed, not merged" };
  if (pr.state === "unknown") return { tone: "quiet", text: "State unknown" };
  const { failedCount, pendingCount, state: checks } = pr.checks;
  const review = pr.review?.state;
  const unresolved = pr.comments?.unresolved ?? 0;
  if (pr.mergeability?.state === "conflicts") return { tone: "bad", text: "Has merge conflicts" };
  if (checks === "failing") return { tone: "bad", text: failedCount ? `${plural(failedCount, "check")} failing` : "Checks failing" };
  if (review === "changes_requested") return { tone: "bad", text: "Changes requested" };
  if (checks === "pending") return { tone: "wait", text: pendingCount ? `${plural(pendingCount, "check")} running` : "Checks running" };
  if (unresolved > 0) return { tone: "wait", text: `${plural(unresolved, "comment")} to resolve` };
  if (pr.state === "draft") return { tone: "quiet", text: "Draft" };
  if (review === "review_required" || review === "review_requested") return { tone: "wait", text: "Waiting for review" };
  // Not "ready to merge": GitHub may still be working that out, or a branch rule may hold it.
  if (review === "approved") return { tone: "good", text: checks === "passing" ? "Approved, checks pass" : "Approved" };
  return checks === "passing" ? { tone: "good", text: "Checks pass" } : { tone: "quiet", text: "Open" };
}

export interface PrStep {
  key: "checks" | "review" | "comments" | "merge";
  tone: PrTone;
  text: string;
}
/** The way to a merge, step by step; null for a PR whose way is over or not known. */
export function prSteps(pr: PullRequest): PrStep[] | null {
  if (pr.state !== "open" && pr.state !== "draft") return null;
  const { passedCount = 0, failedCount = 0, pendingCount = 0, state } = pr.checks;
  const total = passedCount + failedCount + pendingCount;
  const review = pr.review?.state;
  const { total: comments, unresolved } = pr.comments ?? { total: 0, unresolved: 0 };
  const conflicts = pr.mergeability?.state === "conflicts";
  return [
    {
      key: "checks",
      tone: state === "failing" ? "bad" : state === "pending" ? "wait" : state === "passing" ? "good" : "quiet",
      text: total > 0 ? `${passedCount} of ${total}` : state === "passing" ? "Passing" : state === "failing" ? "Failing" : state === "pending" ? "Running" : "None",
    },
    {
      key: "review",
      tone: review === "approved" ? "good" : review === "changes_requested" ? "bad" : review === "review_required" || review === "review_requested" ? "wait" : "quiet",
      text: review === "approved" ? "Approved" : review === "changes_requested" ? "Changes" : review === "review_required" || review === "review_requested" ? "Waiting" : "None",
    },
    {
      key: "comments",
      tone: unresolved > 0 ? "wait" : comments > 0 ? "good" : "quiet",
      text: unresolved > 0 ? `${unresolved} open` : comments > 0 ? "None open" : "None",
    },
    {
      key: "merge",
      tone: conflicts ? "bad" : prVerdict(pr).tone === "good" ? "good" : "quiet",
      text: conflicts ? "Conflicts" : pr.state === "draft" ? "Draft" : "Open",
    },
  ];
}

/** The key for one PR's own lookup; `tick` changes on a timer so its state refreshes. */
export const prDetailKey = (url: string, tick: number) => `${url}~${tick}`;

/**
 * The key for a thread's PR lookup: the part before "~" changes when a turn starts or
 * ends (the history is re-read); `tick` changes on a timer so states refresh.
 */
export function prsKey(thread: { id: string; latestAttentionAt: number; status: string }, tick: number): string {
  return `${repoKey(thread)}~${tick}`;
}
export function scanKeyOfPrsKey(key: string): string {
  return key.split("~")[0]!;
}
