// bb-plugin-threads-manager frontend: a replacement sidebar thread list.
// Pinned, then your custom sections, then the rest by date, project/repo or status, then what
// is snoozed. The peek card, dragging, snoozing and the list's motion have files of their own.
import { startTransition, useEffect, useMemo, useRef, useState, type ComponentPropsWithRef, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import * as HoverCard from "@radix-ui/react-hover-card";
import {
  ThreadTitle,
  UrlLink,
  definePluginApp,
  experimental_ThreadActionsContextMenu as ThreadActionsContextMenu,
  experimental_ThreadActionsMenu as ThreadActionsMenu,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_showErrorToast as showErrorToast,
  experimental_useRpcKeyedQuery as useRpcKeyedQuery,
  experimental_useSidebarThreadSplit as useSidebarThreadSplit,
  experimental_useSidebarThreads as useSidebarThreads,
  experimental_useThreadRequests as useThreadRequests,
  useBbNavigate,
  useSdk,
  useSidebarThreadDraft,
  useSidebarThreadRowStatus,
  useSidebarThreadShortcut,
  type PluginSidebarThread,
  type PluginThreadListProps,
} from "@get-bb/plugin-sdk/app";
import { githubPrStatus, rpcContract, type PullRequest } from "./contract";
import { useRowDrag } from "./drag";
import { useListMotion } from "./motion";
import {
  activityAt,
  agentNodes,
  badgeSince,
  buildLayout,
  dropWrites,
  foldKey,
  foldPathTo,
  formatAge,
  formatClock,
  formatDuration,
  isWorkflowWorker,
  matchesQuery,
  nextAttention,
  parsePrUrl,
  prDetailKey,
  prSignals,
  prsKey,
  queryTokens,
  repoKey,
  rowBadge,
  scanKeyOfPrsKey,
  shownSubagentState,
  splitSnoozed,
  subagentsCanRun,
  summarizeAgents,
  threadIdOfRepoKey,
  type AgentKind,
  type BadgeTone,
  type RowBadge,
  type AgentSummary,
  type DropTarget,
  type GroupBy,
  type Snooze,
  type Subagent,
  type SubagentState,
  type TreeNode,
  type WorkflowGroup,
} from "./organize";
import {
  SUBAGENT_LOOKS,
  SUBAGENT_PAGE,
  SUBAGENT_TAB,
  SubagentPage,
  SubagentTab,
  openSubagentAction,
  subagentHref,
  subagentStore,
  useIsClaudeThread,
} from "./subagent-tab";
import { Peek } from "./peek";
import { ProviderBadge } from "./provider-badge";
import { StepPoller, useStep } from "./live-step";
import { SnoozeMenu, backLabel, snoozeAction, useSnoozeActions, useSnoozes } from "./snooze";
import { Icon } from "@/components/ui/icon";
import { usePortalScopeProps } from "@/lib/portal-scope";
import { cn } from "@/lib/utils";

/** Per-client view state; values read back are untrusted. */
function useLocalState<T>(key: string, initial: T, valid: (value: unknown) => value is T) {
  // Kept from the plugin's first id so saved group-by and folds survive the rename.
  const storageKey = `thread-organizer:${key}`;
  const [value, setValue] = useState<T>(() => {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "null");
      return valid(stored) ? stored : initial;
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    localStorage.setItem(storageKey, JSON.stringify(value));
  }, [storageKey, value]);
  return [value, setValue] as const;
}
const GROUPINGS: readonly { id: GroupBy; label: string }[] = [
  { id: "date", label: "Date" },
  { id: "project", label: "Project" },
  { id: "status", label: "Status" },
];
const isGroupBy = (value: unknown): value is GroupBy => GROUPINGS.some((g) => g.id === value);
const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";
const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

const PR_STATES: Record<PullRequest["state"], { icon: string; className: string; label: string }> = {
  open: { icon: "GitPullRequestArrow", className: "text-success-foreground", label: "Open" },
  draft: { icon: "GitPullRequestDraft", className: "text-muted-foreground", label: "Draft" },
  merged: { icon: "GitMerge", className: "text-pr-merged", label: "Merged" },
  closed: { icon: "GitPullRequestClosed", className: "text-destructive-text", label: "Closed" },
  unknown: { icon: "GitPullRequest", className: "text-muted-foreground", label: "Pull request" },
};
/** PRs the hover card shows at once; more get arrows that cycle through them. */
const PR_PAGE = 3;
/** PR states refresh on this timer even when the thread itself is quiet. */
const PR_REFRESH_MS = 120_000;
/** The PR Dashboard plugin ("My PRs"). While it runs, PRs open in its page instead of the browser. */
const MY_PRS_PLUGIN = "bb-github-pr-dashboard";

/** Whether My PRs is installed, enabled and running; checked again whenever `tick` changes. */
function useMyPrsAvailable(tick: number): boolean {
  const sdk = useSdk();
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let live = true;
    sdk.plugins.list().then(
      ({ plugins }) => {
        if (live) setAvailable(plugins.some((p) => p.id === MY_PRS_PLUGIN && p.enabled && p.status === "running"));
      },
      () => {
        if (live) setAvailable(false);
      },
    );
    return () => {
      live = false;
    };
  }, [sdk, tick]);
  return available;
}
const REVIEWS: Record<string, { icon: string; className: string; label: string }> = {
  approved: { icon: "CircleCheck", className: "text-success-foreground", label: "Approved" },
  changes_requested: { icon: "AlertTriangle", className: "text-destructive-text", label: "Changes requested" },
  review_required: { icon: "Clock", className: "text-muted-foreground", label: "Review required" },
  review_requested: { icon: "Clock", className: "text-muted-foreground", label: "Review requested" },
};
const CHECKS: Record<string, { icon: string; className: string; label: string }> = {
  passing: { icon: "Check", className: "text-success-foreground", label: "checks passing" },
  failing: { icon: "X", className: "text-destructive-text", label: "checks failing" },
  pending: { icon: "Clock", className: "text-amber-500", label: "checks running" },
};
/**
 * A row arriving in a group (it opened, or the thread moved in) fades and rises 4px over
 * 200ms on bb's ease-out, staggered by --stagger. Reduced motion keeps a 150ms fade only.
 */
const ROW_ENTER =
  "animate-in fade-in slide-in-from-bottom-1 duration-200 ease-out [--tw-animation-fill-mode:both] [--tw-animation-delay:var(--stagger)] motion-reduce:duration-150 motion-reduce:[--tw-enter-translate-y:0] motion-reduce:[--tw-animation-delay:0s]";
/** Stagger 25ms per row, capped at 6 rows (150ms) so a long group never waits on its tail. */
const staggerOf = (index: number) => `${Math.min(index, 6) * 25}ms`;
/** Folding is quieter than unfolding: a 100ms fade on bb's ease-in, then the rows go. */
const FOLD_MS = 100;
const FOLD_EXIT = "animate-out fade-out duration-100 ease-in [--tw-animation-fill-mode:forwards]";

/** Shape says how an agent came to exist; colour stays reserved for status. */
const KINDS: Record<AgentKind, { icon: string; label: string }> = {
  spawned: { icon: "ChildThread", label: "spawned" },
  fork: { icon: "Fork", label: "fork" },
  workflow: { icon: "Workflow", label: "workflow" },
};
/** Claude Code's Agent tool runs subagents inside the thread; bb lists them in no thread list. */
const SUBAGENT_KIND = { icon: "UserRound", label: "subagent" };
const CLAUDE_CODE = "claude-code";
/** How often a thread's subagents are read again while one of them runs. */
const SUBAGENT_REFRESH_MS = 10_000;
/** How many running rows are asked what they are doing now. */
const STEP_ROWS = 30;
/** How long a row shows the sweep that says its run just finished. */
const FINISH_MS = 1_200;

/** What the palette commands act on: the list on screen, or null while bb shows another one. */
let mountedList: { search: () => void; next: () => void } | null = null;

/** A row with agents under it: its fold key, whether it is open, and what its agents are doing. */
interface FoldInfo {
  key: string;
  open: boolean;
  summary: AgentSummary;
  /** Names the row in the pill's accessible label. */
  name: string;
}

/** Indicator kinds with a bucket of their own in the status line; "unread" is what is left. */
const BUCKETED = new Set(["waiting-for-input", "unread-error", "queued-failed", "runtime", "background-agent", "background-command", "workflow"]);

/** Only threads in a checkout with no branch can be in a folder of many repos. */
const needsRepo = (thread: PluginSidebarThread) =>
  thread.environment?.path != null && thread.environment.branchName === null;
/**
 * Only a worktree's branch PR is the thread's own. A plain project checkout is shared by many
 * threads and its branch is whatever was checked out last, so its PR would land on all of them;
 * those threads show the PRs they created or the user linked instead.
 */
const prEnvironmentId = (thread: PluginSidebarThread) =>
  thread.environment?.isWorktree && thread.environment.branchName ? thread.environment.id : null;

interface ListContext {
  activeThreadId: string | null;
  onNavigate: () => void;
  labelOf: (thread: PluginSidebarThread) => string;
  /** The muted line under a title; in Project mode the group header already names the repo. */
  subtitleOf: (thread: PluginSidebarThread) => string | null;
  /** PRs the thread opened plus the PR on its branch, newest first. */
  prsOf: (thread: PluginSidebarThread) => PullRequest[];
  myPrs: boolean;
  /** The thread's Claude Code subagents as shown, newest first. */
  subagentsOf: (thread: PluginSidebarThread) => Subagent[];
  /** Fold keys of the rows showing their agents; every other row with agents is folded. */
  unfolded: readonly string[];
  toggleFold: (key: string) => void;
  /** Render time, for each row's activity age. */
  now: number;
  /** The snooze a row on the shelf is under; null for every other row. */
  snoozeOf: (thread: PluginSidebarThread) => Snooze | null;
  canSnooze: (threadId: string) => boolean;
  snooze: (threadIds: readonly string[], until: number | null) => void;
  wake: (threadIds: readonly string[]) => void;
  archive: (threadIds: readonly string[]) => void;
  /** Search words, marked in each title. */
  tokens: readonly string[];
  /** Selected thread ids in list order; the row menu acts on all of them. */
  selected: readonly string[];
  /** Adds or removes one row, or with `range` every row from the last one picked. */
  select: (threadId: string, range: boolean) => void;
  clearSelection: () => void;
  /** The thread the peek card shows. */
  peeked: string | null;
  /** Null on a phone, where the card has no room beside the list. */
  peek: ((threadId: string) => void) | null;
  /** The thread being dragged, and where it would land. */
  dragging: string | null;
  dropTarget: DropTarget | null;
}

/** The threads in some rows, everything nested under them included. */
const threadsIn = (nodes: readonly TreeNode<PluginSidebarThread>[]): PluginSidebarThread[] =>
  nodes.flatMap((node) => [node.thread, ...threadsIn(agentNodes(node))]);

function OrganizerList({
  activeThreadId,
  activeProjectId,
  isCompactViewport,
  onNavigate,
  experimental_scrollElement: scroller,
}: PluginThreadListProps) {
  const { status, threads, projects, sections } = useSidebarThreads();
  // Note every thread's badge as it changes, drawn or not, so a row first drawn mid-run counts from its start.
  const badgeNow = Date.now();
  for (const t of threads) badgeSince(BADGE_SINCE, t, rowBadge(t), badgeNow);
  const sdk = useSdk();
  const navigate = useBbNavigate();
  const [groupBy, setGroupBy] = useLocalState<GroupBy>("groupBy", "date", isGroupBy);
  const [collapsed, setCollapsed] = useLocalState<string[]>("collapsed", [], isStringList);
  const [unfolded, setUnfolded] = useLocalState<string[]>("unfolded", [], isStringList);
  const [creating, setCreating] = useState(false);
  /** The status bucket the list is narrowed to; not kept across reloads. */
  const [focus, setFocus] = useState<string | null>(null);
  const [compact, setCompact] = useLocalState<boolean>("compact", false, isBoolean);
  const [snoozedOpen, setSnoozedOpen] = useLocalState<boolean>("snoozedOpen", false, isBoolean);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<readonly string[]>([]);
  const [peeked, setPeeked] = useState<string | null>(null);
  const snoozes = useSnoozes();
  const { canSnooze, snooze, wake } = useSnoozeActions();
  const { requestArchive } = useThreadRequests();
  const list = useRef<HTMLDivElement>(null);
  const glow = useRef<HTMLDivElement>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const motion = useListMotion(list, glow);
  const portalScope = usePortalScopeProps();

  // Workflow agents are hidden threads; they show under the thread that started them.
  const visible = useMemo(
    () => threads.filter((t) => !t.isArchived && (!t.isHidden || isWorkflowWorker(t))),
    [threads],
  );
  // A workflow run can start dozens of agents: their repo and PR lookups are skipped.
  const looked = useMemo(() => visible.filter((t) => !isWorkflowWorker(t)), [visible]);
  const repoKeys = useMemo(() => looked.filter(needsRepo).map(repoKey), [looked]);
  const repos = useRpcKeyedQuery({
    contract: rpcContract,
    method: "repos",
    keys: repoKeys,
    enabled: repoKeys.length > 0,
  }).data;
  // Keys change at each turn start and end; keep the last answer so the label doesn't flicker meanwhile.
  const lastRepo = useRef(new Map<string, string>());
  for (const [key, value] of Object.entries(repos ?? {})) {
    if (value.repo) lastRepo.current.set(threadIdOfRepoKey(key), value.repo);
  }
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), PR_REFRESH_MS);
    return () => clearInterval(timer);
  }, []);
  const myPrs = useMyPrsAvailable(tick);
  const prKeys = useMemo(() => looked.map((t) => prsKey(t, tick)), [looked, tick]);
  const created = useRpcKeyedQuery({
    contract: rpcContract,
    method: "threadPrs",
    keys: prKeys,
    enabled: prKeys.length > 0,
  }).data;
  // Keys change per turn and per tick; keep the last answer so badges don't blink meanwhile.
  const lastPrs = useRef(new Map<string, PullRequest[]>());
  for (const [key, value] of Object.entries(created ?? {})) {
    lastPrs.current.set(threadIdOfRepoKey(key), value.prs);
  }
  const environmentIds = useMemo(
    () => [...new Set(looked.flatMap((t) => prEnvironmentId(t) ?? []))],
    [looked],
  );
  const lastSubagents = useRef(new Map<string, Subagent[]>());
  const lastLiveTick = useRef(new Map<string, number>());
  const [liveTick, setLiveTick] = useState(0);
  const prs = useRpcKeyedQuery({
    pluginId: "bb--github-pr-status",
    contract: githubPrStatus,
    method: "pullRequests",
    keys: environmentIds,
    enabled: environmentIds.length > 0,
  }).data;

  // The branch PR as bb reports it has no comments; ask GitHub for the same PR with them.
  const branchUrlSignature = [
    ...new Set(Object.values(prs ?? {}).flatMap((row) => (row.outcome === "available" ? [row.pullRequest.url] : []))),
  ].join("\n");
  const detailKeys = useMemo(
    () => (branchUrlSignature ? branchUrlSignature.split("\n").map((url) => prDetailKey(url, tick)) : []),
    [branchUrlSignature, tick],
  );
  const details = useRpcKeyedQuery({
    contract: rpcContract,
    method: "prDetails",
    keys: detailKeys,
    enabled: detailKeys.length > 0,
  }).data;
  // Keys change per tick; keep the last answer GitHub gave so the badge doesn't blink meanwhile.
  const lastDetails = useRef(new Map<string, PullRequest>());
  for (const { pr } of Object.values(details ?? {})) {
    if (pr.state !== "unknown") lastDetails.current.set(pr.url, pr);
  }

  const runningIds = looked.filter((t) => rowBadge(t)?.tone === "running").slice(0, STEP_ROWS).map((t) => t.id).join("\n");

  const { drag, onPointerDown } = useRowDrag(scroller, ghost, (threadId, target) => {
    const thread = threads.find((t) => t.id === threadId);
    if (!thread) return;
    void (async () => {
      for (const write of dropWrites(thread, target)) {
        if (write.op === "pin") await sdk.threads.pin({ threadId });
        else if (write.op === "unpin") await sdk.threads.unpin({ threadId });
        else if (write.op === "section") await sdk.threads.update({ threadId, sectionId: write.sectionId });
        else await sdk.threads.reorderPinned({ threadId, previousThreadId: write.previousThreadId, nextThreadId: write.nextThreadId });
      }
    })().catch((error: unknown) => showErrorToast({ error, fallbackMessage: "Couldn't move the thread" }));
  });

  /** Every thread row on screen, top to bottom. */
  const rowOrder = () =>
    [...(list.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [])].map((row) => row.dataset.row!);
  const tokens = useMemo(() => queryTokens(query), [query]);
  // A selected thread that left (archived, deleted) leaves the selection with it.
  const selected = picked.filter((id) => looked.some((t) => t.id === id));

  const projectNames = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);
  const context: ListContext = {
    activeThreadId,
    onNavigate,
    labelOf: (thread) =>
      (needsRepo(thread)
        ? (repos?.[repoKey(thread)]?.repo ?? lastRepo.current.get(thread.id))
        : null) ??
      projectNames.get(thread.projectId) ??
      "Other",
    subtitleOf: (thread) =>
      groupBy === "project" ? (thread.environment?.branchName ?? null) : context.labelOf(thread),
    myPrs,
    prsOf: (thread) => {
      const opened = created?.[prsKey(thread, tick)]?.prs ?? lastPrs.current.get(thread.id) ?? [];
      const id = prEnvironmentId(thread);
      const row = id ? prs?.[id] : undefined;
      const onBranch =
        row?.outcome === "available" ? [lastDetails.current.get(row.pullRequest.url) ?? row.pullRequest] : [];
      const all = [...onBranch, ...[...opened].reverse()];
      return all.filter((pr, i) => all.findIndex((other) => other.url === pr.url) === i);
    },
    subagentsOf: (thread) =>
      (lastSubagents.current.get(thread.id) ?? [])
        .map((agent) => ({ ...agent, state: shownSubagentState(agent, subagentsCanRun(thread)) }))
        .reverse(),
    unfolded,
    toggleFold: (key) =>
      setUnfolded((keys) => (keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key])),
    now: Date.now(),
    snoozeOf: (thread) => (away.has(thread.id) ? (snoozes[thread.id] ?? null) : null),
    canSnooze,
    snooze: (ids, until) => {
      snooze(ids, until);
      setPicked([]);
    },
    wake,
    archive: (ids) => {
      void requestArchive(ids).catch((error: unknown) => showErrorToast({ error, fallbackMessage: "Couldn't archive" }));
      setPicked([]);
    },
    tokens,
    selected,
    select: (threadId, range) => {
      const order = rowOrder();
      const from = order.indexOf(picked.at(-1) ?? "");
      const to = order.indexOf(threadId);
      if (range && from !== -1 && to !== -1) {
        const run = order.slice(Math.min(from, to), Math.max(from, to) + 1);
        // The row just picked stays last: the next range starts from it.
        setPicked([...picked.filter((id) => !run.includes(id)), ...run.filter((id) => id !== threadId), threadId]);
      } else {
        setPicked(picked.includes(threadId) ? picked.filter((id) => id !== threadId) : [...picked, threadId]);
      }
    },
    clearSelection: () => setPicked([]),
    peeked,
    peek: isCompactViewport ? null : (threadId) => setPeeked((id) => (id === threadId ? null : threadId)),
    dragging: drag?.threadId ?? null,
    dropTarget: drag?.target ?? null,
  };
  const layoutOptions = { now: context.now, groupBy, labelOf: context.labelOf };
  // Snoozed rows leave the layout after it is built, so their agents go with them.
  const { layout: awakeLayout, snoozed } = splitSnoozed(buildLayout(visible, sections, layoutOptions), snoozes, context.now);
  const away = new Set(threadsIn(snoozed).map((t) => t.id));
  // A snooze that ended (its time came, or news did) is dropped, so menus stop offering to end it.
  const endedSnoozes = visible.filter((t) => snoozes[t.id] !== undefined && !away.has(t.id)).map((t) => t.id).join("\n");
  useEffect(() => {
    if (endedSnoozes) wake(endedSnoozes.split("\n"));
  }, [endedSnoozes, wake]);
  const awake = looked.filter((t) => !away.has(t.id));
  // What wants a look, one bucket per thread by bb's indicator (workflow agents report through their owner).
  const stats = [
    { key: "needs", label: "need you", icon: "CircleQuestion", className: "text-warning-text", kinds: ["waiting-for-input"] },
    { key: "failed", label: "failed", icon: "CircleX", className: "text-destructive-text", kinds: ["unread-error", "queued-failed"] },
    { key: "running", label: "running", icon: "Spinner", className: "text-sky-500", kinds: ["runtime", "background-agent", "background-command", "workflow"] },
    { key: "unread", label: "unread", icon: "CircleCheck", className: "text-primary", kinds: null },
  ]
    .map((stat) => {
      const match = (t: PluginSidebarThread) =>
        stat.kinds ? stat.kinds.includes(t.indicator) : t.isUnread && !BUCKETED.has(t.indicator);
      return { ...stat, match, n: awake.filter(match).length };
    })
    .filter((stat) => stat.n > 0);
  // A focus whose last thread left clears itself, so the list never sticks on an empty filter.
  const focused = stats.find((stat) => stat.key === focus) ?? null;
  const layout = focused
    ? buildLayout(visible.filter((t) => focused.match(t) && !away.has(t.id)), sections, layoutOptions)
    : awakeLayout;
  // A search looks everywhere, folded, nested and snoozed threads included, and lists what it finds flat.
  const find = (words: readonly string[]) =>
    looked
      .filter((t) =>
        matchesQuery(words, [
          t.displayTitle,
          context.labelOf(t),
          t.environment?.branchName,
          ...context.prsOf(t).flatMap((pr) => [`#${pr.number}`, pr.headRefName]),
        ]),
      )
      .sort((a, b) => activityAt(b, context.now) - activityAt(a, context.now));
  const results =
    tokens.length === 0
      ? null
      : find(tokens).map((thread): TreeNode<PluginSidebarThread> => ({ thread, kind: null, children: [], workflows: [] }));
  const openFirst = (text: string) => {
    const words = queryTokens(text);
    const first = words.length > 0 ? find(words)[0] : undefined;
    if (first) {
      navigate.toThread(first.id);
      onNavigate();
    }
    return first !== undefined;
  };
  const roots = [...layout.pinned, ...layout.sections.flatMap((g) => g.nodes), ...layout.rest.flatMap((g) => g.nodes)];

  // Subagents are read only for Claude Code rows on screen: in an open group, under unfolded rows.
  const onScreen: PluginSidebarThread[] = [];
  const collectOnScreen = (nodes: readonly TreeNode<PluginSidebarThread>[]) => {
    for (const node of nodes) {
      if (node.thread.providerId === CLAUDE_CODE) onScreen.push(node.thread);
      if (unfolded.includes(foldKey(node.thread.id))) collectOnScreen(node.children);
    }
  };
  if (!collapsed.includes("pinned")) collectOnScreen(layout.pinned);
  for (const g of layout.sections) if (!collapsed.includes(`section:${g.key}`)) collectOnScreen(g.nodes);
  for (const g of layout.rest) if (!collapsed.includes(`${groupBy}:${g.key}`)) collectOnScreen(g.nodes);
  // Read again on a timer only while one may be running. bb counts background agents only;
  // a foreground one is caught when its turn ends, or once a read has seen it start.
  const isLive = (t: PluginSidebarThread) =>
    t.activity.backgroundAgents > 0 ||
    (subagentsCanRun(t) && (lastSubagents.current.get(t.id) ?? []).some((a) => a.state === "running" || a.state === "started"));
  const anyLive = onScreen.some(isLive);
  useEffect(() => {
    if (!anyLive) return;
    const timer = setInterval(() => setLiveTick((n) => n + 1), SUBAGENT_REFRESH_MS);
    return () => clearInterval(timer);
  }, [anyLive]);
  // A live thread's key moves each tick; once quiet it gets a key it never had, so its final
  // state is read rather than an older answer cached under a key used before it went live.
  const subagentKeyList = onScreen.map((t) => {
    if (isLive(t)) {
      lastLiveTick.current.set(t.id, liveTick);
      return `${repoKey(t)}~${liveTick}`;
    }
    return `${repoKey(t)}~quiet${lastLiveTick.current.get(t.id) ?? ""}`;
  });
  const subagentSignature = subagentKeyList.join("\n");
  const subagentKeys = useMemo(() => subagentKeyList, [subagentSignature]); // the signature stands for the list
  const subagentData = useRpcKeyedQuery({
    contract: rpcContract,
    method: "subagents",
    keys: subagentKeys,
    enabled: subagentKeys.length > 0,
  }).data;
  // Keys change per turn and per tick; keep the last answer so rows don't blink meanwhile.
  for (const key of subagentKeys) {
    const answer = subagentData?.[key];
    if (answer) lastSubagents.current.set(threadIdOfRepoKey(key), answer.agents);
  }
  // Open subagent lists them in thread menus.
  useEffect(() => subagentStore.setSubagents(new Map(lastSubagents.current)), [subagentData]);

  // Opening a thread that sits under folded rows unfolds them once; folding them again sticks.
  const reveal = activeThreadId ? (foldPathTo(roots, activeThreadId) ?? []) : [];
  const revealSignature = reveal.join("\n");
  useEffect(() => {
    if (reveal.length === 0) return;
    setUnfolded((keys) => {
      const missing = reveal.filter((key) => !keys.includes(key));
      return missing.length > 0 ? [...keys, ...missing] : keys;
    });
  }, [activeThreadId, revealSignature]); // revealSignature stands for `reveal`, a new array each render

  // Rows with agents, at any depth. "Unfold agents" opens these; workflow groups stay folded.
  const parentKeys: string[] = [];
  const collectParents = (nodes: readonly TreeNode<PluginSidebarThread>[]) => {
    for (const node of nodes) {
      const agents = agentNodes(node);
      if (agents.length > 0 || context.subagentsOf(node.thread).length > 0) parentKeys.push(foldKey(node.thread.id));
      collectParents(agents);
    }
  };
  collectParents(roots);
  const anyUnfolded = parentKeys.some((key) => unfolded.includes(key));

  const toggle = (id: string) =>
    setCollapsed((keys) => (keys.includes(id) ? keys.filter((k) => k !== id) : [...keys, id]));
  const newThreadIn = (sectionId: string) =>
    navigate.toCompose({
      projectId: activeProjectId ?? projects[0]?.id,
      placement: { sectionId, pinned: false },
      focusPrompt: true,
    });

  // Questions first, then failures, then unread results, whatever is folded or filtered.
  const upNext = nextAttention(awake, activeThreadId);
  const goNext = () => {
    if (!upNext) return;
    navigate.toThread(upNext.id);
    onNavigate();
  };
  const goNextRef = useRef(goNext);
  goNextRef.current = goNext;
  useEffect(() => {
    const search = () => {
      searchField.current?.focus();
      searchField.current?.select();
    };
    const mounted = { search, next: () => goNextRef.current() };
    mountedList = mounted;
    const slash = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
      if ((event.target as Element).closest?.("input, textarea, select, [contenteditable]")) return;
      event.preventDefault();
      search();
    };
    window.addEventListener("keydown", slash);
    return () => {
      window.removeEventListener("keydown", slash);
      if (mountedList === mounted) mountedList = null;
    };
  }, []);

  const peekedThread = peeked ? looked.find((t) => t.id === peeked) : undefined;
  const rowElement = (threadId: string) => list.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(threadId)}"]`) ?? null;
  const peekAnchor = peekedThread ? rowElement(peekedThread.id) : null;
  const focusRow = (threadId: string | undefined) =>
    list.current?.querySelector<HTMLElement>(`a[data-sidebar-thread-id="${CSS.escape(threadId ?? "")}"]`)?.focus();
  // Up and Down walk the rows (from the search field too), Space peeks, X selects.
  const onKeyDown = (event: KeyboardEvent) => {
    const onRow = (event.target as HTMLElement).dataset.sidebarThreadId;
    const inSearch = event.target === searchField.current;
    if (event.key === "Escape" && selected.length > 0) return context.clearSelection();
    if (event.metaKey || event.ctrlKey || event.altKey || (!onRow && !inSearch)) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const order = rowOrder();
      const at = onRow ? order.indexOf(onRow) : -1;
      const to = at + (event.key === "ArrowDown" ? 1 : -1);
      event.preventDefault();
      if (to < 0) searchField.current?.focus();
      else focusRow(order[to]);
    } else if (onRow && event.key === " " && context.peek) {
      event.preventDefault();
      context.peek(onRow);
    } else if (onRow && event.key.toLowerCase() === "x") {
      event.preventDefault();
      context.select(onRow, event.shiftKey);
    }
  };

  if (status === "loading") {
    return (
      <div className="flex flex-col gap-4 px-4 py-3" aria-busy="true" aria-label="Loading threads">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="flex animate-pulse gap-2.5 motion-reduce:animate-none">
            <span className="size-5 shrink-0 rounded-md bg-state-hover" />
            <span className="flex flex-1 flex-col gap-1.5 py-0.5">
              <span className="h-3 w-4/5 rounded bg-state-hover" />
              <span className="h-2.5 w-2/5 rounded bg-state-hover" />
            </span>
          </div>
        ))}
      </div>
    );
  }
  if (status === "error") {
    return (
      <p className="mx-2 mt-1 flex items-center gap-2 rounded-lg border border-border px-2.5 py-2 text-xs text-destructive-text">
        <Icon name="CircleX" className="size-3.5 shrink-0" aria-hidden />
        Couldn't load threads.
      </p>
    );
  }

  const group = (id: string, label: string, nodes: TreeNode<PluginSidebarThread>[], drop: string, extra?: Partial<GroupProps>) => (
    <GroupView key={id} id={id} label={label} nodes={nodes} drop={drop} collapsed={collapsed} toggle={toggle} context={context} {...extra} />
  );
  const quiet = stats.length === 0;
  return (
    <div
      ref={list}
      {...motion}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      data-selecting={selected.length > 0 ? "" : undefined}
      data-dragging={drag ? "" : undefined}
      data-compact={compact ? "" : undefined}
      className="group/list @container/list relative flex flex-col gap-5 px-2 pb-4 text-sm data-dragging:cursor-grabbing"
    >
      {/* The hover highlight: one shape that travels between rows. motion.ts moves it. */}
      <div
        ref={glow}
        aria-hidden
        style={{ opacity: 0 }}
        className="pointer-events-none absolute top-0 left-0 rounded-lg bg-state-hover transition-[transform,width,height,opacity] duration-150 ease-out motion-reduce:transition-none"
      />
      <div className="sticky top-0 z-20 -mx-2 flex flex-col gap-2.5 bg-sidebar px-2 pt-1 pb-2">
        <SearchField field={searchField} count={looked.length} onSearch={(text) => startTransition(() => setQuery(text))} onOpen={openFirst} />
        <div className="flex flex-wrap items-center gap-1 px-1">
          <div
            className="relative grid min-w-36 flex-1 grid-cols-3 rounded-lg border border-border bg-state-hover/50 p-0.5 text-xs"
            role="radiogroup"
            aria-label="Group threads by"
          >
            {/* The thumb is a third of the track and slides by whole widths. */}
            <span
              aria-hidden
              style={{ transform: `translateX(${GROUPINGS.findIndex((g) => g.id === groupBy) * 100}%)` }}
              className="absolute inset-y-0.5 left-0.5 w-[calc((100%-4px)/3)] rounded-md bg-background shadow-sm dark:bg-state-active transition-transform duration-200 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none"
            />
            {GROUPINGS.map((option) => (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={groupBy === option.id}
                onClick={() => setGroupBy(option.id)}
                className={cn(
                  "relative rounded-md px-1 py-1 text-center font-medium text-muted-foreground transition-[color,transform] duration-150 ease-out hover:text-foreground active:scale-95",
                  groupBy === option.id && "text-foreground",
                )}
              >
                {option.label}
              </button>
            ))}
          </div>
          <HeaderButton
            icon={compact ? "LayoutList" : "Rows2"}
            label={compact ? "Show details under each title" : "Compact rows"}
            className="rounded-md p-1.5"
            onClick={() => setCompact(!compact)}
          />
          {parentKeys.length > 0 ? (
            <HeaderButton
              icon={anyUnfolded ? "ChevronsUp" : "ChevronsDown"}
              label={anyUnfolded ? "Fold agents" : "Unfold agents"}
              className="rounded-md p-1.5"
              onClick={() => setUnfolded(anyUnfolded ? [] : parentKeys)}
            />
          ) : null}
          <HeaderButton icon="FolderPlus" label="New section" className="rounded-md p-1.5" onClick={() => setCreating(true)} />
        </div>
        {/* Meter: each bucket's share of the list; the grey rest is quiet threads. */}
        <div className="mx-2 flex h-1 gap-0.5 overflow-hidden rounded-full" aria-hidden>
          {stats.map((stat) => (
            <span
              key={stat.key}
              style={{ flexGrow: stat.n }}
              className={cn(
                "rounded-full bg-current transition-[flex-grow,opacity] duration-300 ease-out motion-reduce:transition-none",
                stat.className,
                focused && focused.key !== stat.key && "opacity-30",
              )}
            />
          ))}
          <span
            style={{ flexGrow: Math.max(awake.length - stats.reduce((n, stat) => n + stat.n, 0), 0) }}
            className="rounded-full bg-border transition-[flex-grow] duration-300 ease-out motion-reduce:transition-none"
          />
        </div>
        <div className="@container flex h-6 items-center gap-0.5 px-1 font-mono text-[11px] leading-4 text-muted-foreground">
          {stats.map((stat) => (
            <button
              key={stat.key}
              type="button"
              aria-pressed={focused?.key === stat.key}
              aria-label={`${stat.n} ${stat.label}`}
              title={focused?.key === stat.key ? "Show all threads" : `Show only threads that ${stat.key === "needs" ? "need you" : stat.key === "unread" ? "are unread" : stat.label}`}
              onClick={() => setFocus(focused?.key === stat.key ? null : stat.key)}
              className={cn(
                "group/chip flex items-center rounded-md border border-transparent px-1.5 py-0.5 whitespace-nowrap transition-[color,background-color,transform] duration-150 ease-out hover:bg-state-hover hover:text-foreground active:scale-95",
                focused?.key === stat.key && "border-border bg-state-active text-foreground",
              )}
            >
              <Icon name={stat.icon} className={cn("mr-1 size-3", stat.className)} aria-hidden />
              {/* Keyed by the count, so a change rolls the new number in. */}
              <span key={stat.n} className="text-foreground tabular-nums animate-in fade-in slide-in-from-bottom-2 duration-200 motion-reduce:[--tw-enter-translate-y:0]">
                {stat.n}
              </span>
              {/* With three or more kinds the words would wrap: they unroll on the one in use. */}
              <span
                className={cn(
                  "grid transition-[grid-template-columns] duration-200 ease-out motion-reduce:transition-none",
                  stats.length < 3 || focused?.key === stat.key
                    ? "grid-cols-[1fr]"
                    : "grid-cols-[0fr] group-hover/chip:grid-cols-[1fr] group-focus-visible/chip:grid-cols-[1fr]",
                )}
              >
                <span className="overflow-hidden">
                  <span className="pl-1">{stat.label}</span>
                </span>
              </span>
            </button>
          ))}
          {quiet ? (
            <span className="flex items-center gap-1.5 px-1.5">
              <Icon name="Coffee" className="size-3" aria-hidden />
              all quiet
            </span>
          ) : null}
          {upNext ? (
            <button
              type="button"
              title={`Open ${upNext.displayTitle}`}
              onClick={goNext}
              className="group/next ml-auto flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-foreground transition-[background-color,transform] duration-150 ease-out hover:bg-state-hover active:scale-95"
            >
              <span className="@max-[13rem]:sr-only">Next</span>
              <Icon name="ArrowRight" className="size-3 transition-transform duration-150 ease-out group-hover/next:translate-x-0.5" aria-hidden />
            </button>
          ) : null}
        </div>
      </div>
      {creating ? (
        <InlineInput
          placeholder="Section name"
          onDone={(name) => {
            setCreating(false);
            if (name) void sdk.threadSections.create({ name });
          }}
        />
      ) : null}

      {results ? (
        <section className="flex flex-col gap-0.5" aria-label="Search results">
          <p role="status" className="flex h-7 items-center px-2 font-mono text-[11px] text-muted-foreground">
            {results.length === 0 ? "No thread matches" : `${results.length} ${results.length === 1 ? "match" : "matches"}`}
          </p>
          {results.map((node, index) => (
            <RowTree key={node.thread.id} node={node} index={index} context={context} />
          ))}
          {results.length === 0 ? (
            <p className="mx-1 rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
              Search looks at titles, projects, branches and PR numbers.
            </p>
          ) : null}
        </section>
      ) : (
        <>
          {/* While a row is dragged, Pinned is there to drop on even with no pins. */}
          {layout.pinned.length > 0 || drag ? group("pinned", "Pinned", layout.pinned, "pinned", { empty: "Drop here to pin." }) : null}
          {layout.sections.map((g) =>
            group(`section:${g.key}`, g.label, g.nodes, `section:${g.key}`, {
              empty: "Drag threads here, or use a thread's menu.",
              newThread: () => newThreadIn(g.key),
              section: {
                rename: (name) => void sdk.threadSections.update({ id: g.key, name }),
                remove: () => void sdk.threadSections.delete({ id: g.key }),
              },
            }),
          )}
          {layout.rest.map((g) =>
            group(`${groupBy}:${g.key}`, g.label, g.nodes, "rest", {
              newThread:
                groupBy === "project"
                  ? () => navigate.toCompose({ projectId: g.nodes[0]!.thread.projectId, focusPrompt: true })
                  : undefined,
            }),
          )}
          {snoozed.length > 0 && !focused ? (
            <GroupView
              id="snoozed"
              label="Snoozed"
              nodes={snoozed}
              collapsed={snoozedOpen ? [] : ["snoozed"]}
              toggle={() => setSnoozedOpen(!snoozedOpen)}
              context={context}
            />
          ) : null}
        </>
      )}
      {visible.length === 0 ? (
        <p className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground">
          <Icon name="ListView" className="size-4" aria-hidden />
          No threads yet. Start one with New thread.
        </p>
      ) : null}

      {selected.length > 0 ? (
        <BulkBar
          count={selected.length}
          onRead={() => {
            for (const threadId of selected) void sdk.threads.markRead({ threadId });
            context.clearSelection();
          }}
          onSnooze={(until) => context.snooze(selected, until)}
          onArchive={() => context.archive(selected)}
          onClear={context.clearSelection}
        />
      ) : null}
      {drag
        ? createPortal(
            <div {...portalScope} ref={ghost} aria-hidden className="pointer-events-none fixed top-0 left-0 z-50">
              <span className="flex max-w-60 items-center gap-2 rounded-lg border border-border bg-popover px-2.5 py-1.5 text-[13px] text-popover-foreground shadow-lg animate-in fade-in zoom-in-95 duration-150">
                <Icon name={drag.target?.kind === "pinned" ? "Pin" : "MoveTo"} className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate">{threads.find((t) => t.id === drag.threadId)?.displayTitle}</span>
              </span>
            </div>,
            document.body,
          )
        : null}
      <StepPoller threadIds={runningIds} />
      {peekedThread && peekAnchor ? (
        <Peek
          thread={peekedThread}
          place={[context.labelOf(peekedThread), peekedThread.environment?.branchName].filter(Boolean).join(" · ")}
          tile={<StatusIcon thread={peekedThread} />}
          pullRequests={
            context.prsOf(peekedThread).length > 0 ? (
              <div className="flex flex-col gap-0.5 border-t border-border p-1">
                {context.prsOf(peekedThread).slice(0, PR_PAGE).map((pr) => (
                  <PrCardItem key={pr.url} pr={pr} myPrs={myPrs} onNavigate={onNavigate} />
                ))}
              </div>
            ) : null
          }
          anchor={peekAnchor}
          scroller={scroller}
          onNavigate={onNavigate}
          onClose={() => {
            setPeeked(null);
            focusRow(peekedThread.id);
          }}
        />
      ) : null}
    </div>
  );
}

/** What to do with the selected rows; it rises from the bottom of the list with the first one. */
function BulkBar({
  count,
  onRead,
  onSnooze,
  onArchive,
  onClear,
}: {
  count: number;
  onRead: () => void;
  onSnooze: (until: number | null) => void;
  onArchive: () => void;
  onClear: () => void;
}) {
  return (
    <div
      role="toolbar"
      aria-label={`${count} selected`}
      className="sticky bottom-2 z-20 flex items-center gap-0.5 rounded-xl border border-border bg-popover p-1 pl-3 text-popover-foreground shadow-lg animate-in fade-in slide-in-from-bottom-4 duration-200 ease-out motion-reduce:[--tw-enter-translate-y:0]"
    >
      <span className="mr-auto text-xs font-medium tabular-nums">
        <span key={count} className="inline-block animate-in fade-in slide-in-from-bottom-2 duration-200 motion-reduce:[--tw-enter-translate-y:0]">
          {count}
        </span>{" "}
        selected
      </span>
      <HeaderButton icon="MailOpen" label="Mark read" className="rounded-lg p-2" onClick={onRead} />
      <SnoozeMenu onPick={onSnooze} trigger={<HeaderButton icon="Clock" label="Snooze" className="rounded-lg p-2" />} />
      <HeaderButton icon="Archive" label="Archive" className="rounded-lg p-2" onClick={onArchive} />
      <HeaderButton icon="X" label="Clear selection" className="rounded-lg p-2" onClick={onClear} />
    </div>
  );
}

interface GroupProps {
  id: string;
  label: string;
  nodes: TreeNode<PluginSidebarThread>[];
  /** What dropping a row here does (drag.ts): "pinned", "section:<id>" or "rest"; none on the shelf. */
  drop?: string;
  collapsed: readonly string[];
  toggle: (id: string) => void;
  context: ListContext;
  /** Shown while the group has no rows; without it the group is not drawn empty. */
  empty?: string;
  newThread?: () => void;
  section?: { rename: (name: string) => void; remove: () => void };
}

function GroupView({ id, label, nodes, drop, collapsed, toggle, context, empty, newThread, section }: GroupProps) {
  const sdk = useSdk();
  const [renaming, setRenaming] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const isCollapsed = collapsed.includes(id);
  const target = context.dropTarget;
  const isTarget =
    target !== null &&
    (target.kind === "section" ? drop === `section:${target.sectionId}` : drop === target.kind);
  const unread = threadsIn(nodes).filter((t) => t.isUnread);
  // A closed group still says what is going on inside it.
  const inside = isCollapsed ? summarizeAgents(nodes) : null;
  const urgent = inside
    ? [
        { n: inside.needs, look: STATUS_LOOKS["waiting-for-input"]!, label: "need you" },
        { n: inside.failed, look: FAILED, label: "failed" },
        { n: inside.running, look: RUNNING, label: "running" },
      ].filter((entry) => entry.n > 0)
    : [];
  return (
    <section
      data-drop={drop}
      className={cn(
        "relative flex flex-col gap-0.5 rounded-xl outline-2 outline-offset-2 outline-transparent transition-[outline-color,background-color] duration-150 ease-out",
        // Pinned has an order, so it shows a line where the row lands; the others light up whole.
        isTarget && (target.kind !== "pinned" || nodes.length === 0) && "bg-primary/5 outline-primary/40",
      )}
    >
      {renaming && section ? (
        <InlineInput
          initial={label}
          placeholder="Section name"
          onDone={(name) => {
            setRenaming(false);
            if (name && name !== label) section.rename(name);
          }}
        />
      ) : (
        <div data-glide={`group:${id}`} className="group/header relative flex h-7 items-center gap-2 px-2">
          <button
            type="button"
            onClick={() => toggle(id)}
            aria-expanded={!isCollapsed}
            className="flex min-w-0 items-center gap-1.5 font-mono text-[11px] font-medium tracking-wider text-muted-foreground uppercase transition-colors duration-150 ease-out hover:text-foreground"
          >
            <Icon
              name="ChevronRight"
              className={cn(
                "size-3 shrink-0 transition-transform duration-150 ease-out motion-reduce:transition-none",
                !isCollapsed && "rotate-90",
              )}
              aria-hidden
            />
            <span className="truncate">{label}</span>
          </button>
          <span className="h-px min-w-2 flex-1 bg-border transition-colors duration-150 group-hover/header:bg-foreground/20" aria-hidden />
          <div className="pointer-events-none flex translate-x-1 items-center gap-0.5 opacity-0 transition-[opacity,transform] duration-150 ease-out group-hover/header:pointer-events-auto group-hover/header:translate-x-0 group-hover/header:opacity-100 focus-within:pointer-events-auto focus-within:translate-x-0 focus-within:opacity-100">
            {unread.length > 0 ? (
              <HeaderButton
                icon="MailOpen"
                label={`Mark ${unread.length} read in ${label}`}
                onClick={() => unread.forEach((t) => void sdk.threads.markRead({ threadId: t.id }))}
              />
            ) : null}
            {newThread ? <HeaderButton icon="Plus" label={`New thread in ${label}`} onClick={newThread} /> : null}
            {section ? (
              <>
                <HeaderButton icon="Edit" label={`Rename ${label}`} onClick={() => setRenaming(true)} />
                <HeaderButton
                  icon="Trash2"
                  label={confirmDelete ? `Click again to delete ${label}` : `Delete ${label} (threads stay)`}
                  className={confirmDelete ? "text-destructive-text" : undefined}
                  onClick={() => (confirmDelete ? section.remove() : setConfirmDelete(true))}
                  onBlur={() => setConfirmDelete(false)}
                />
              </>
            ) : null}
          </div>
          {urgent.map(({ n, look, label: what }) => (
            <span
              key={what}
              title={`${n} ${what}`}
              className={cn("flex shrink-0 items-center gap-0.5 font-mono text-[11px] tabular-nums animate-in fade-in duration-200", textColourOf(look.className))}
            >
              <Icon name={look.icon} className="size-3" aria-label={what} />
              {n}
            </span>
          ))}
          <span
            className="shrink-0 font-mono text-[11px] text-muted-foreground/70 tabular-nums"
            aria-label={`${nodes.length} ${nodes.length === 1 ? "thread" : "threads"}`}
          >
            {nodes.length}
          </span>
        </div>
      )}
      {isCollapsed ? null : nodes.length === 0 ? (
        empty ? (
          <p className="mx-1 rounded-lg border border-dashed border-border px-2.5 py-2 text-xs text-muted-foreground/80">{empty}</p>
        ) : null
      ) : (
        nodes.map((node, index) => (
          <div key={node.thread.id} data-pin={drop === "pinned" ? node.thread.id : undefined} className="relative">
            {isTarget && target.kind === "pinned" ? (
              <DropLine
                at={target.nextThreadId === node.thread.id ? "top" : target.nextThreadId === null && index === nodes.length - 1 ? "bottom" : null}
              />
            ) : null}
            <RowTree node={node} index={index} context={context} />
          </div>
        ))
      )}
    </section>
  );
}

/** Where a dragged pin lands: a line between two rows. */
function DropLine({ at }: { at: "top" | "bottom" | null }) {
  if (at === null) return null;
  return (
    <span
      aria-hidden
      className={cn(
        "pointer-events-none absolute inset-x-2 z-10 h-0.5 rounded-full bg-primary transition-[scale,opacity] duration-150 ease-out starting:scale-x-50 starting:opacity-0",
        at === "top" ? "-top-px" : "-bottom-px",
      )}
    />
  );
}

function HeaderButton({
  icon,
  label,
  className,
  ...props
}: { icon: string; label: string } & Omit<ComponentPropsWithRef<"button">, "children" | "type" | "title" | "aria-label">) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      {...props}
      className={cn(
        "rounded p-0.5 text-muted-foreground transition-[color,background-color,transform] duration-150 ease-out hover:bg-state-hover hover:text-foreground active:scale-90 data-[state=open]:bg-state-hover data-[state=open]:text-foreground",
        className,
      )}
    >
      <Icon name={icon} className="size-3.5" aria-hidden />
    </button>
  );
}

/**
 * A row and, when unfolded, its agents along a hairline rail. Unfolding plays the rows'
 * entrance (ROW_ENTER, staggered per sibling); folding fades them out over FOLD_MS.
 */
function RowTree({
  node,
  index,
  context,
  parentSubtitle = null,
}: {
  node: TreeNode<PluginSidebarThread>;
  index: number;
  context: ListContext;
  /** The parent's muted line, so a child does not repeat it. */
  parentSubtitle?: string | null;
}) {
  const agents = agentNodes(node);
  const subagents = context.subagentsOf(node.thread);
  const key = foldKey(node.thread.id);
  const open = context.unfolded.includes(key);
  const statesOf = (thread: PluginSidebarThread) => context.subagentsOf(thread).map((a) => a.state);
  const fold: FoldInfo | null =
    agents.length > 0 || subagents.length > 0
      ? { key, open, summary: summarizeAgents(agents, statesOf, statesOf(node.thread)), name: node.thread.displayTitle }
      : null;
  const subtitle = context.subtitleOf(node.thread);
  return (
    <div className="group/tree flex flex-col">
      <Row thread={node.thread} kind={node.kind} index={index} context={context} fold={fold} parentSubtitle={parentSubtitle} />
      {fold ? (
        <Fold open={open}>
          {node.children.map((child, i) => (
            <RowTree key={child.thread.id} node={child} index={i} context={context} parentSubtitle={subtitle} />
          ))}
          {subagents.map((agent, i) => (
            <SubagentRow key={agent.id} agent={agent} thread={node.thread} index={node.children.length + i} context={context} />
          ))}
          {node.workflows.map((group, i) => (
            <WorkflowGroupView
              key={group.key}
              group={group}
              index={node.children.length + subagents.length + i}
              context={context}
            />
          ))}
        </Fold>
      ) : null}
    </div>
  );
}

/**
 * The agents under a row, drawn as a tree: a rail lined up with the row's status tile (1px
 * row border + 8px padding + half the 20px tile), a tick from it to each agent's tile, and
 * the rail ending at the last one. Stays mounted through the fold fade.
 */
function Fold({ open, children }: { open: boolean; children: ReactNode }) {
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  useEffect(() => {
    if (open || !mounted) return;
    const timer = setTimeout(() => setMounted(false), FOLD_MS);
    return () => clearTimeout(timer);
  }, [open, mounted]);
  if (!mounted) return null;
  return (
    <div
      className={cn(
        "ml-[19px] flex flex-col pl-[5px]",
        "[&>*]:relative [&>*]:before:pointer-events-none [&>*]:before:absolute [&>*]:before:top-0 [&>*]:before:bottom-0 [&>*]:before:-left-[5px] [&>*]:before:w-px [&>*]:before:bg-border [&>*:last-child]:before:bottom-auto [&>*:last-child]:before:h-[19px]",
        "[&>*]:after:pointer-events-none [&>*]:after:absolute [&>*]:after:top-[19px] [&>*]:after:-left-[5px] [&>*]:after:h-px [&>*]:after:w-[13px] [&>*]:after:bg-border",
        !open && FOLD_EXIT,
      )}
    >
      {children}
    </div>
  );
}

/** One workflow's agents under the thread that ran it: a row of their own, folded by default. */
function WorkflowGroupView({
  group,
  index,
  context,
}: {
  group: WorkflowGroup<PluginSidebarThread>;
  index: number;
  context: ListContext;
}) {
  const open = context.unfolded.includes(group.key);
  const summary = summarizeAgents(group.nodes);
  const look = summary.needs
    ? STATUS_LOOKS["waiting-for-input"]!
    : summary.failed
      ? FAILED
      : summary.running
        ? STATUS_LOOKS.workflow!
        : DONE;
  return (
    <div className="group/tree flex flex-col">
      <div
        className={cn("relative flex items-start gap-2.5 rounded-lg border border-transparent px-2 py-2", ROW_ENTER)}
        style={{ ["--stagger" as string]: staggerOf(index) }}
      >
        <StatusTile look={look} />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[13px] leading-5 text-foreground/80">{group.label}</span>
          <div className="mt-1 flex min-w-0 items-center gap-1.5 text-xs leading-4 text-muted-foreground">
            <Icon name={KINDS.workflow.icon} className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate">{KINDS.workflow.label}</span>
            <AgentPill
              fold={{ key: group.key, open, summary, name: group.label }}
              onToggle={() => context.toggleFold(group.key)}
            />
          </div>
        </div>
      </div>
      <Fold open={open}>
        {group.nodes.map((node, i) => (
          <RowTree key={node.thread.id} node={node} index={i} context={context} />
        ))}
      </Fold>
    </div>
  );
}

/** A status look's colour alone: its spin or pulse belongs to the icon, never to text. */
const textColourOf = (className: string) =>
  className
    .split(" ")
    .filter((c) => c.startsWith("text-"))
    .join(" ");

/**
 * The fold control on a row with agents: chevron, count, and the most urgent state among
 * them (needs you, then failed, then running), so a folded row still reports its agents.
 */
function AgentPill({ fold, onToggle }: { fold: FoldInfo; onToggle: () => void }) {
  const { summary, open } = fold;
  const count = `${summary.count} ${summary.count === 1 ? "agent" : "agents"}`;
  const state = summary.needs
    ? { look: STATUS_LOOKS["waiting-for-input"]!, count: summary.needs, text: `${summary.needs} needs you` }
    : summary.failed
      ? { look: FAILED, count: summary.failed, text: `${summary.failed} failed` }
      : summary.running
        ? { look: RUNNING, count: summary.running, text: `${summary.running} running` }
        : null;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      title={state?.text}
      aria-label={`${open ? "Fold" : "Unfold"} ${count} of ${fold.name}${state ? `, ${state.text}` : ""}`}
      className="relative z-10 ml-auto flex shrink-0 items-center gap-1 rounded-md border border-border bg-state-hover/50 py-px pr-1.5 pl-0.5 font-mono text-[11px] leading-4 text-muted-foreground transition-colors duration-150 ease-out hover:bg-state-hover hover:text-foreground"
    >
      <Icon
        name="ChevronRight"
        className={cn("size-3 transition-transform duration-150 ease-out motion-reduce:transition-none", open && "rotate-90")}
        aria-hidden
      />
      <span>{count}</span>
      {state ? (
        <>
          <Icon
            name={state.look.icon}
            className={cn("size-3 motion-reduce:animate-none", state.look.className)}
            aria-hidden
          />
          {/* The number alone, as in the header's chips: the icon says which state, and the live step needs the room. */}
          <span className={textColourOf(state.look.className)}>{state.count}</span>
        </>
      ) : (
        <Icon name={DONE.icon} className={cn("size-3", DONE.className)} aria-hidden />
      )}
    </button>
  );
}

function Row({
  thread,
  kind,
  index,
  context,
  fold,
  parentSubtitle,
}: {
  thread: PluginSidebarThread;
  kind: AgentKind | null;
  index: number;
  context: ListContext;
  fold: FoldInfo | null;
  parentSubtitle: string | null;
}) {
  const sdk = useSdk();
  const badge = rowBadge(thread);
  const since = badgeSince(BADGE_SINCE, thread, badge, context.now);
  const split = useSidebarThreadSplit(thread.id);
  const [renaming, setRenaming] = useState(false);
  const prs = context.prsOf(thread);
  const ownSubtitle = context.subtitleOf(thread);
  // Under a parent the line names the kind; the place shows only where it differs.
  // Workflow agents sit under their workflow's row, which already says both.
  const subtitle =
    kind === null
      ? ownSubtitle
      : kind === "workflow"
        ? null
        : [KINDS[kind].label, ownSubtitle !== parentSubtitle ? ownSubtitle : null].filter(Boolean).join(" · ");
  const branch = thread.environment?.branchName ?? null;
  const requestRename = () => setRenaming(true);
  const { hasUnsubmittedDraft } = useSidebarThreadDraft(thread.id);
  const shortcut = useSidebarThreadShortcut(thread.id);
  const step = useStep(badge?.tone === "running" ? thread.id : null);
  const snoozed = context.snoozeOf(thread);
  const selected = context.selected.includes(thread.id);
  const active = thread.id === context.activeThreadId;
  const justFinished = badge?.tone === "success" && context.now - since < FINISH_MS;
  // The buttons mount on first hover or focus: on every row at once they made a long list slow.
  const [armed, setArmed] = useState(false);
  const arm = () => setArmed(true);
  const onClick = (event: MouseEvent) => {
    // Shift picks a run of rows, Alt one row; once rows are picked a plain click adds to them.
    if (event.shiftKey || event.altKey || (context.selected.length > 0 && !event.metaKey && !event.ctrlKey)) {
      event.preventDefault();
      context.select(thread.id, event.shiftKey);
    } else {
      context.onNavigate();
    }
  };

  return (
    <ThreadActionsContextMenu
      thread={thread}
      requestRename={requestRename}
      disabled={renaming}
      dragging={context.dragging === thread.id}
      experimental_bulkThreads={selected ? context.selected.map((id) => ({ id })) : undefined}
    >
      <div
        data-row={thread.id}
        data-glide={thread.id}
        onPointerEnter={arm}
        onFocus={arm}
        className={cn(
          "group/row relative flex items-start gap-2.5 rounded-lg border px-2 transition-[background-color,border-color,opacity,scale] duration-150 ease-out active:scale-[0.985] has-[button:active]:scale-100 motion-reduce:active:scale-100",
          // Workflow agents come by the dozen: one line each, tighter.
          kind === "workflow" ? "py-1.5" : "py-2 group-data-compact/list:py-1",
          // The open thread: filled, outlined, and marked by an accent bar on its left edge.
          active
            ? "border-border bg-linear-to-r from-primary/15 via-state-active to-state-active before:absolute before:inset-y-2 before:-left-px before:w-0.5 before:origin-center before:rounded-full before:bg-primary before:shadow-[0_0_8px_var(--primary)] before:transition-[scale] before:duration-200 before:ease-out starting:before:scale-y-0 motion-reduce:before:transition-none"
            : // Needs you and failed tint the whole row, so they show from the far end of a long list.
              badge?.tone === "warning"
              ? "border-transparent bg-warning-text/8"
              : badge?.tone === "error"
                ? "border-transparent bg-destructive-text/6"
                : "border-transparent",
          selected && "border-primary/40 bg-primary/10",
          context.peeked === thread.id && "border-border bg-state-hover",
          context.dragging === thread.id && "opacity-40",
          ROW_ENTER,
        )}
        style={{ ["--stagger" as string]: staggerOf(index) }}
      >
        {justFinished ? (
          // One pass of green over the row when its run ends in front of you.
          <span className="pointer-events-none absolute inset-0 overflow-hidden rounded-lg motion-reduce:hidden" aria-hidden>
            <span className="absolute inset-y-0 -left-1/2 w-1/2 bg-linear-to-r from-transparent via-success-foreground/25 to-transparent animate-out slide-out-to-right-[300%] duration-700 ease-out [--tw-animation-fill-mode:forwards]" />
          </span>
        ) : null}
        <StatusIcon thread={thread} />
        {/* Over the status icon: a checkbox, on hover or while rows are being picked. */}
        <button
          type="button"
          role="checkbox"
          aria-checked={selected}
          aria-label={`Select ${thread.displayTitle}`}
          tabIndex={-1}
          onClick={(event) => context.select(thread.id, event.shiftKey)}
          className={cn(
            "absolute left-2 z-10 flex size-5 items-center justify-center rounded-md border border-border bg-background text-primary-foreground opacity-0 transition-[opacity,background-color,border-color,transform] duration-150 ease-out hover:border-primary hover:opacity-100 active:scale-90 group-data-selecting/list:opacity-100",
            kind === "workflow" ? "top-1.5" : "top-2 group-data-compact/list:top-1",
            selected && "border-primary bg-primary",
          )}
        >
          {selected ? <Icon name="Check" className="size-3.5 animate-in zoom-in-50 duration-150" aria-hidden /> : null}
        </button>
        <div className="flex min-w-0 flex-1 flex-col">
          {renaming ? (
            <InlineInput
              initial={thread.title ?? thread.displayTitle}
              placeholder="Thread title"
              onDone={(title) => {
                setRenaming(false);
                if (title && title !== thread.displayTitle) void sdk.threads.update({ threadId: thread.id, title });
              }}
            />
          ) : (
            // The ::after overlay makes the whole row open the thread; the PR link and menu sit above it.
            <div className="flex min-w-0 items-center gap-2">
            <a
              href={thread.href}
              {...split.splitProps}
              draggable={false}
              onClick={onClick}
              aria-label={thread.displayTitle}
              aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
              data-sidebar-thread-shortcut-target=""
              data-sidebar-thread-id={thread.id}
              className={cn(
                "min-w-0 flex-1 truncate text-[13px] leading-5 outline-none after:absolute after:inset-0 after:rounded-lg after:content-[''] focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset",
                thread.isUnread
                  ? "font-medium text-foreground"
                  : kind === null
                    ? "text-foreground/90"
                    : "text-foreground/80",
              )}
            >
              {context.tokens.length > 0 ? <Marked text={thread.displayTitle} tokens={context.tokens} /> : <ThreadTitle threadId={thread.id} />}
            </a>
            {/* Jump key while the modifier is held, else the state pill or the age; hovering swaps them for the row's buttons. */}
            <span className="flex shrink-0 items-center gap-1 font-mono text-[11px] leading-5 text-muted-foreground/80 tabular-nums transition-opacity duration-150 ease-out group-hover/row:opacity-0 group-has-[[data-row-actions]_:focus-visible]/row:opacity-0 group-has-[[data-row-actions]_[data-state=open]]/row:opacity-0 group-data-selecting/list:opacity-100!">
              {hasUnsubmittedDraft ? <Icon name="Edit" className="size-3" aria-label="Unsent draft" /> : null}
              {shortcut ? (
                <kbd className="rounded border border-border bg-background px-1 font-mono leading-4 text-foreground animate-in fade-in zoom-in-90 duration-100">
                  {shortcut.label}
                </kbd>
              ) : snoozed ? (
                <span title={`Snoozed ${backLabel(snoozed.until)}`}>{snoozed.until === null ? "on news" : formatClock(snoozed.until)}</span>
              ) : badge ? (
                <StatePill badge={badge} since={since} />
              ) : (
                <span title={`Last activity ${new Date(thread.latestAttentionAt).toLocaleString()}`}>
                  {formatAge(context.now - thread.latestAttentionAt)}
                </span>
              )}
            </span>
            </div>
          )}
          <div
            className={cn(
              "mt-1 flex min-w-0 items-center gap-1.5 text-xs leading-4 text-muted-foreground",
              // Compact rows keep this line only while it has news: a live step, or agents.
              badge?.tone !== "running" && !fold && "group-data-compact/list:hidden",
            )}
          >
            <ProviderBadge providerId={thread.providerId} threadId={thread.id} />
            {kind === "spawned" || kind === "fork" ? (
              <Icon name={KINDS[kind].icon} className="size-3.5 shrink-0" aria-hidden />
            ) : null}
            {step ? (
              // While it runs the line says what it is doing; keyed, so each new step rolls in.
              <span
                key={step}
                title={[step, subtitle].filter(Boolean).join("\n")}
                className="truncate text-sky-500 animate-in fade-in slide-in-from-bottom-1 duration-200 ease-out motion-reduce:[--tw-enter-translate-y:0]"
              >
                {step}
              </span>
            ) : /* By project the line names the branch; skip it when the PR line below says the same. */
            subtitle && subtitle !== prs[0]?.headRefName ? (
              // No branch glyph on the row: a git icon there read as a PR. The branch is in the tooltip.
              <span
                className="truncate"
                title={[thread.environment?.path, branch && `Branch ${branch}`].filter(Boolean).join("\n") || undefined}
              >
                {subtitle}
              </span>
            ) : null}
            {fold ? <AgentPill fold={fold} onToggle={() => context.toggleFold(fold.key)} /> : null}
          </div>
          {/* Its pull request, on a line of its own: the state icon, then the branch it was opened from. */}
          {prs.length > 0 ? (
            <div className="mt-1 flex min-w-0 group-data-compact/list:hidden">
              <PrSummary prs={prs} myPrs={context.myPrs} onNavigate={context.onNavigate} />
            </div>
          ) : null}
        </div>
        {armed ? <RowActions thread={thread} badge={badge} context={context} requestRename={requestRename} /> : null}
      </div>
    </ThreadActionsContextMenu>
  );
}

/**
 * The search box. It keeps its own text, and the list follows as a transition: in a long list a
 * letter shows at once and the rows catch up. `onOpen` gets what is typed now, not what the list shows.
 */
function SearchField({
  field,
  count,
  onSearch,
  onOpen,
}: {
  field: RefObject<HTMLInputElement | null>;
  count: number;
  onSearch: (text: string) => void;
  /** Opens the first match; false when there is none. */
  onOpen: (text: string) => boolean;
}) {
  const [text, setText] = useState("");
  const change = (next: string) => {
    setText(next);
    onSearch(next);
  };
  return (
    <div className="relative mx-1">
      <Icon name="Search" className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <input
        ref={field}
        type="text"
        role="searchbox"
        value={text}
        onChange={(event) => change(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            change("");
            event.currentTarget.blur();
          } else if (event.key === "Enter" && !event.nativeEvent.isComposing && onOpen(text)) {
            change("");
          }
        }}
        aria-label="Search threads"
        placeholder={`Search ${count} ${count === 1 ? "thread" : "threads"}`}
        className="peer h-8 w-full rounded-lg border border-border bg-state-hover/40 pr-8 pl-8 text-[13px] outline-none transition-[border-color,background-color,box-shadow] duration-150 ease-out placeholder:text-muted-foreground hover:bg-state-hover/70 focus:border-primary/60 focus:bg-background focus:shadow-[0_0_0_3px_color-mix(in_oklab,var(--primary)_16%,transparent)]"
      />
      {text ? (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => {
            change("");
            field.current?.focus();
          }}
          className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded-md p-1 text-muted-foreground animate-in fade-in zoom-in-75 duration-150 hover:bg-state-hover hover:text-foreground"
        >
          <Icon name="X" className="size-3.5" aria-hidden />
        </button>
      ) : (
        <kbd className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded border border-border px-1.5 font-mono text-[11px] leading-4 text-muted-foreground transition-opacity duration-150 peer-focus:opacity-0">
          /
        </kbd>
      )}
    </div>
  );
}

/** A row's buttons: what its state calls for, peek, archive, then bb's whole menu. A narrow list keeps those the menu lacks. */
function RowActions({
  thread,
  badge,
  context,
  requestRename,
}: {
  thread: PluginSidebarThread;
  badge: RowBadge | null;
  context: ListContext;
  requestRename: () => void;
}) {
  const sdk = useSdk();
  const snoozed = context.snoozeOf(thread) !== null;
  const failed = (error: unknown) => showErrorToast({ error, fallbackMessage: "That didn't work" });
  return (
    <div
      data-row-actions=""
      className="pointer-events-none absolute top-1 right-1 z-10 flex translate-x-1 items-center gap-px rounded-lg border border-border bg-popover p-0.5 opacity-0 shadow-sm starting:translate-x-1! starting:opacity-0! transition-[opacity,transform] duration-150 ease-out group-hover/row:pointer-events-auto group-hover/row:translate-x-0 group-hover/row:opacity-100 has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:translate-x-0 has-[:focus-visible]:opacity-100 has-[[data-state=open]]:pointer-events-auto has-[[data-state=open]]:translate-x-0 has-[[data-state=open]]:opacity-100 group-data-selecting/list:hidden group-data-dragging/list:hidden"
    >
      {snoozed ? (
        <HeaderButton icon="BellDot" label="Wake now" className="rounded-md p-1" tabIndex={-1} onClick={() => context.wake([thread.id])} />
      ) : badge?.tone === "running" ? (
        <HeaderButton
          icon="Square"
          label="Stop"
          className="rounded-md p-1 hover:text-destructive-text"
          tabIndex={-1}
          onClick={() => void sdk.threads.stop({ threadId: thread.id }).catch(failed)}
        />
      ) : thread.status === "error" ? (
        <HeaderButton
          icon="RotateCcw"
          label="Retry"
          className="rounded-md p-1"
          tabIndex={-1}
          onClick={() => void sdk.threads.retry({ threadId: thread.id }).catch(failed)}
        />
      ) : context.canSnooze(thread.id) ? (
        <SnoozeMenu
          onPick={(until) => context.snooze([thread.id], until)}
          trigger={<HeaderButton icon="Clock" label="Snooze" className="rounded-md p-1 @max-[14rem]/list:hidden" tabIndex={-1} />}
        />
      ) : null}
      {context.peek ? (
        <HeaderButton
          icon="Eye"
          label="Peek and reply (Space)"
          data-peek-button=""
          aria-expanded={context.peeked === thread.id}
          className="rounded-md p-1"
          tabIndex={-1}
          onClick={() => context.peek?.(thread.id)}
        />
      ) : null}
      <HeaderButton icon="Archive" label="Archive" className="rounded-md p-1 @max-[14rem]/list:hidden" tabIndex={-1} onClick={() => context.archive([thread.id])} />
      <ThreadActionsMenu
        thread={thread}
        requestRename={requestRename}
        align="end"
        trigger={(props) => <HeaderButton {...props} icon="MoreHorizontal" label="Thread actions" className={cn(props.className, "rounded-md p-1")} />}
      />
    </div>
  );
}

/** A title with the search's words marked. */
function Marked({ text, tokens }: { text: string; tokens: readonly string[] }) {
  const words = new RegExp(`(${tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  // split keeps the captured words, at the odd places.
  return text.split(words).map((part, i) =>
    i % 2 === 1 ? (
      <mark key={i} className="rounded-xs bg-primary/25 text-foreground">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

type StatusLook = { icon: string; className: string; label: string };
const RUNNING: StatusLook = { icon: "Spinner", className: "animate-spin text-sky-500", label: "Running" };
const FAILED: StatusLook = { icon: "CircleX", className: "text-destructive-text", label: "Failed" };
const DONE: StatusLook = { icon: "CircleCheck", className: "text-success-foreground/70", label: "Done" };
/** Coloured looks for bb's indicator kinds; bb's own glyph is monochrome. */
const STATUS_LOOKS: Record<string, StatusLook> = {
  runtime: RUNNING,
  "background-agent": { ...RUNNING, label: "Background agent running" },
  "background-command": { ...RUNNING, label: "Background command running" },
  workflow: { ...RUNNING, className: "animate-spin text-indigo-500", label: "Workflow running" },
  goal: { icon: "Star", className: "text-warning-text", label: "Working on a goal" },
  "plan-mode": { icon: "ListView", className: "text-violet-500", label: "Planning" },
  // Pulses until answered: the one loop here, and it reports a live state.
  "waiting-for-input": {
    icon: "CircleQuestion",
    className: "text-warning-text animate-pulse motion-reduce:animate-none",
    label: "Needs you",
  },
  "queued-waiting": { icon: "Clock", className: "text-sky-500", label: "Message queued" },
  "queued-failed": { ...FAILED, label: "Queued message failed" },
  "unread-error": FAILED,
  "unread-success": { ...DONE, className: "text-success-foreground", label: "Finished, not read yet" },
};
const BADGE_COLOURS: Record<BadgeTone, string> = {
  running: "text-sky-500",
  warning: "text-warning-text",
  pending: "text-muted-foreground",
  error: "text-destructive-text",
  success: "text-success-foreground",
};
/** Each row's badge and when it began; module-level so it outlives the list remounting. */
const BADGE_SINCE = new Map<string, { state: string; at: number }>();

/** Elapsed time while running, the local time it began otherwise, on a pill tinted by state. */
function StatePill({ badge, since }: { badge: RowBadge; since: number }) {
  const running = badge.tone === "running";
  return (
    <span
      title={`${badge.label} since ${new Date(since).toLocaleString()}`}
      className={cn("relative flex items-center gap-1 rounded-full px-1.5", BADGE_COLOURS[badge.tone])}
    >
      <span className="absolute inset-0 rounded-full bg-current opacity-10" aria-hidden />
      {/* No icon: the row's status tile already shows it. */}
      {running ? null : <span className="relative size-1.5 rounded-full bg-current" aria-hidden />}
      <span className="sr-only">{badge.label}</span>
      <span className="relative">{running ? <Elapsed since={since} /> : formatClock(since)}</span>
    </span>
  );
}

/** Time since `since`, ticking every second on its own so the list doesn't re-render. */
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return formatDuration(now - since);
}

/** Kinds bb shows even over another plugin's row status. */
const OVERRIDES_ROW_STATUS = new Set(["runtime", "unread-error", "waiting-for-input"]);

/**
 * A Claude Code subagent under the thread that ran it: label, state, steps and run time.
 * It has no thread of its own: the row opens its page (prompt, steps, report) in the main area.
 */
function SubagentRow({
  agent,
  thread,
  index,
  context,
}: {
  agent: Subagent;
  thread: PluginSidebarThread;
  index: number;
  context: ListContext;
}) {
  const look = SUBAGENT_LOOKS[agent.state];
  const steps = `${agent.steps} ${agent.steps === 1 ? "step" : "steps"}`;
  const duration = formatDuration(agent.durationMs ?? Date.now() - agent.startedAt);
  return (
    <a
      href={subagentHref(thread.id, agent.id)}
      data-glide={`subagent:${agent.id}`}
      data-glow=""
      draggable={false}
      onClick={context.onNavigate}
      aria-label={`${agent.label}: ${look.label}, ${steps}, ${duration}. Opens its prompt, steps and report`}
      className={cn(
        // Padding stands in for the other rows' 1px border, so the tree's rail lines up.
        "relative flex cursor-pointer items-start gap-2.5 rounded-lg p-[9px] transition-[scale] duration-150 ease-out active:scale-[0.985] focus-visible:outline-2 focus-visible:outline-ring",
        ROW_ENTER,
      )}
      style={{ ["--stagger" as string]: staggerOf(index) }}
    >
      <StatusTile look={look} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[13px] leading-5 text-foreground/80">{agent.label}</span>
        <span className="mt-1 flex min-w-0 items-center gap-1.5 text-xs leading-4 text-muted-foreground">
          <ProviderBadge providerId={thread.providerId} threadId={thread.id} subagentId={agent.id} focusable={false} />
          <Icon name={SUBAGENT_KIND.icon} fallback="ChildThread" className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">{[SUBAGENT_KIND.label, steps, duration].join(" · ")}</span>
        </span>
      </span>
    </a>
  );
}

function StatusIcon({ thread }: { thread: PluginSidebarThread }) {
  const rowStatus = useSidebarThreadRowStatus(thread.id);
  if (rowStatus && !OVERRIDES_ROW_STATUS.has(thread.indicator)) {
    return (
      <span title={rowStatus.label} className="flex size-5 shrink-0 items-center justify-center rounded-md bg-state-hover">
        <ThreadStatusGlyph indicator={thread.indicator} rowStatus={rowStatus} size="compact" />
      </span>
    );
  }
  // An unknown (newer) indicator kind falls back to the thread's own status.
  const look = STATUS_LOOKS[thread.indicator] ?? (thread.status === "error" ? FAILED : DONE);
  return <StatusTile look={look} />;
}

/** A status icon on a 20px tile tinted with its own colour, so state reads at a glance. */
function StatusTile({ look }: { look: StatusLook }) {
  return (
    // Keyed by look, so a status change remounts the tile and plays its entrance. A finished
    // check overshoots slightly (a success moment); every other state settles on ease-out.
    <span
      key={look.label}
      title={look.label}
      className={cn(
        "relative flex size-5 shrink-0 animate-in items-center justify-center fade-in zoom-in-50 duration-200 motion-reduce:duration-150 motion-reduce:[--tw-enter-scale:1]",
        textColourOf(look.className),
        look.icon === "CircleCheck" ? "ease-[cubic-bezier(0.34,1.56,0.64,1)]" : "ease-out",
      )}
    >
      <span className="absolute inset-0 rounded-md bg-current opacity-10" aria-hidden />
      <Icon name={look.icon} className={cn("relative size-3.5 motion-reduce:animate-none", look.className)} aria-label={look.label} />
    </span>
  );
}

function checksSummary(checks: PullRequest["checks"]): string {
  const parts = [
    checks.passedCount ? `${checks.passedCount} passed` : "",
    checks.failedCount ? `${checks.failedCount} failing` : "",
    checks.pendingCount ? `${checks.pendingCount} running` : "",
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : (CHECKS[checks.state]?.label ?? "");
}

/** "owner/repo #123" from the PR link. */
function prPlace(pr: PullRequest): string {
  const parsed = parsePrUrl(pr.url);
  return parsed ? `${parsed.owner}/${parsed.repo} #${pr.number}` : `#${pr.number}`;
}

/**
 * Opens a PR in My PRs when that plugin runs (an in-app link bb routes in place), else on
 * GitHub in the browser.
 */
function PrLink({
  pr,
  myPrs,
  onNavigate,
  ...props
}: { pr: PullRequest; myPrs: boolean; onNavigate: () => void } & Omit<ComponentPropsWithRef<"a">, "href">) {
  const parsed = parsePrUrl(pr.url);
  if (myPrs && parsed) {
    const path = [parsed.owner, parsed.repo, String(parsed.number)].map(encodeURIComponent).join("/");
    return <a href={`/plugins/${MY_PRS_PLUGIN}/prs/${path}`} onClick={onNavigate} {...props} />;
  }
  return <UrlLink href={pr.url} {...props} />;
}

/**
 * On the row: the newest PR's state icon in its colour, and the count when there are
 * several. Hovering or focusing it opens a card listing each PR; with one PR the icon
 * itself also opens it.
 */
function PrSummary({ prs, myPrs, onNavigate }: { prs: PullRequest[]; myPrs: boolean; onNavigate: () => void }) {
  const [page, setPage] = useState(0);
  const pages = Math.ceil(prs.length / PR_PAGE);
  // Modulo keeps the page in range when the list shrinks between reads.
  const first = (page % pages) * PR_PAGE;
  const newest = prs[0]!;
  const state = PR_STATES[newest.state] ?? PR_STATES.unknown;
  const signals = prSignals(prs);
  const checks = signals.checks ? CHECKS[signals.checks]! : null;
  const notes = [
    checks ? `${checks.label}${signals.failed ? ` (${signals.failed})` : ""}` : "",
    signals.conflicts ? "merge conflicts" : "",
    signals.review === "changes_requested" ? "changes requested" : signals.review === "approved" ? "approved" : "",
    signals.unresolved
      ? `${signals.unresolved} unresolved review ${signals.unresolved === 1 ? "thread" : "threads"}`
      : signals.comments
        ? `${signals.comments} ${signals.comments === 1 ? "comment" : "comments"}`
        : "",
  ].filter(Boolean);
  const label = [
    prs.length === 1 ? `${state.label} pull request ${prPlace(newest)}` : `${prs.length} pull requests`,
    ...notes,
  ].join(", ");
  // One icon says it all: its shape and colour are the PR's state, and a dot on its corner
  // means it wants a look (red: blocked, amber: pending). The card spells out why.
  const triggerClass =
    "relative z-10 -ml-0.5 flex min-w-0 items-center gap-1.5 rounded px-0.5 text-xs leading-4 transition-colors duration-150 ease-out hover:bg-state-hover";
  const content = (
    <>
      <span className={cn("relative flex shrink-0", state.className)}>
        <Icon name={state.icon} className="size-3.5" aria-hidden />
        {signals.attention ? (
          <span
            className={cn(
              "absolute -top-0.5 -right-0.5 size-1.5 rounded-full",
              signals.attention === "blocked" ? "bg-destructive-text" : "bg-warning-text",
            )}
          />
        ) : null}
      </span>
      {prs.length > 1 ? <span className={cn("shrink-0 font-medium", state.className)}>{prs.length}</span> : null}
      {/* A PR GitHub could not be asked about has no branch name; its number stands in. */}
      <span className="truncate font-mono text-[11px] text-muted-foreground" title={newest.headRefName}>
        {newest.headRefName ?? `#${newest.number}`}
      </span>
    </>
  );
  return (
    <HoverCard.Root openDelay={150} closeDelay={100}>
      <HoverCard.Trigger asChild>
        {prs.length === 1 ? (
          <PrLink pr={newest} myPrs={myPrs} onNavigate={onNavigate} aria-label={label} className={triggerClass}>
            {content}
          </PrLink>
        ) : (
          <button type="button" aria-label={label} className={triggerClass}>
            {content}
          </button>
        )}
      </HoverCard.Trigger>
      <HoverCard.Portal>
        <HoverCard.Content
          {...usePortalScopeProps()}
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          // Enters 150ms on ease-out; leaves faster and fainter. Reduced motion keeps the fades.
          className="z-50 flex w-80 flex-col gap-0.5 rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-lg animate-in fade-in zoom-in-95 duration-150 ease-out data-[state=closed]:animate-out data-[state=closed]:fade-out data-[state=closed]:zoom-out-95 data-[state=closed]:duration-100 data-[state=closed]:ease-in motion-reduce:[--tw-enter-scale:1] motion-reduce:[--tw-exit-scale:1]"
        >
          {prs.slice(first, first + PR_PAGE).map((pr) => (
            <PrCardItem key={pr.url} pr={pr} myPrs={myPrs} onNavigate={onNavigate} />
          ))}
          {pages > 1 ? (
            <div className="flex items-center justify-between border-t border-border px-1 pt-1 text-[11px] text-muted-foreground tabular-nums">
              <button
                type="button"
                aria-label="Previous pull requests"
                onClick={() => setPage((n) => (n - 1 + pages) % pages)}
                className="rounded-md p-1 transition-colors duration-150 ease-out hover:bg-state-hover hover:text-foreground"
              >
                <Icon name="ChevronLeft" className="size-3.5" aria-hidden />
              </button>
              <span aria-live="polite">
                {first + 1}–{Math.min(first + PR_PAGE, prs.length)} of {prs.length}
              </span>
              <button
                type="button"
                aria-label="Next pull requests"
                onClick={() => setPage((n) => (n + 1) % pages)}
                className="rounded-md p-1 transition-colors duration-150 ease-out hover:bg-state-hover hover:text-foreground"
              >
                <Icon name="ChevronRight" className="size-3.5" aria-hidden />
              </button>
            </div>
          ) : null}
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard.Root>
  );
}

/** One PR in the card: title, state · repo #number · lines changed, then a labelled line per fact. */
function PrCardItem({ pr, myPrs, onNavigate }: { pr: PullRequest; myPrs: boolean; onNavigate: () => void }) {
  const state = PR_STATES[pr.state] ?? PR_STATES.unknown;
  const live = pr.state === "open" || pr.state === "draft";
  const checks = live ? CHECKS[pr.checks.state] : undefined;
  const review = live ? REVIEWS[pr.review?.state ?? ""] : undefined;
  const comments = pr.comments && pr.comments.total > 0 ? pr.comments : null;
  const facts: { label: string; icon: string; className: string; text: string }[] = [
    ...(checks ? [{ ...checks, label: "Checks", text: checksSummary(pr.checks) }] : []),
    ...(live && pr.mergeability?.state === "conflicts"
      ? [{ label: "Merge", icon: "DiffConflict", className: "text-destructive-text", text: "Has conflicts" }]
      : []),
    ...(review ? [{ ...review, text: review.label, label: "Review" }] : []),
    ...(comments
      ? [
          {
            label: "Comments",
            icon: "MessageSquare",
            className: comments.unresolved > 0 ? "text-warning-text" : "text-muted-foreground",
            text: comments.unresolved > 0 ? `${comments.unresolved} unresolved of ${comments.total}` : `${comments.total}, none unresolved`,
          },
        ]
      : []),
  ];
  return (
    <PrLink
      pr={pr}
      myPrs={myPrs}
      onNavigate={onNavigate}
      className="flex flex-col gap-1.5 rounded-lg px-3 py-2.5 transition-colors duration-150 ease-out hover:bg-state-hover"
    >
      <span className="truncate text-[13px] leading-5 font-medium text-foreground">{pr.title}</span>
      <span className="flex min-w-0 items-center gap-1.5 font-mono text-[11px] leading-4">
        <span className={cn("flex shrink-0 items-center gap-1 font-medium", state.className)}>
          <Icon name={state.icon} className="size-3.5" aria-hidden />
          {state.label}
        </span>
        <span className="truncate text-muted-foreground">{prPlace(pr)}</span>
        {pr.additions !== undefined && pr.deletions !== undefined ? (
          <span className="ml-auto flex shrink-0 gap-1.5 tabular-nums">
            <span className="text-success-foreground">+{pr.additions}</span>
            <span className="text-destructive-text">−{pr.deletions}</span>
          </span>
        ) : null}
      </span>
      {facts.length > 0 ? (
        <span className="mt-0.5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 border-t border-border pt-2 text-xs leading-4">
          {facts.map((fact) => (
            <span key={fact.label} className="contents">
              <span className="text-muted-foreground">{fact.label}</span>
              <span className={cn("flex min-w-0 items-center gap-1.5", fact.className)}>
                <Icon name={fact.icon} className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate">{fact.text}</span>
              </span>
            </span>
          ))}
        </span>
      ) : null}
    </PrLink>
  );
}

function InlineInput({
  initial = "",
  placeholder,
  onDone,
}: {
  initial?: string;
  placeholder: string;
  onDone: (value: string | null) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const finish = (value: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(value?.trim() || null);
  };
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <input
      ref={ref}
      defaultValue={initial}
      placeholder={placeholder}
      aria-label={placeholder}
      maxLength={200}
      onKeyDown={(event) => {
        if (event.key === "Enter") finish(event.currentTarget.value);
        if (event.key === "Escape") finish(null);
      }}
      onBlur={(event) => finish(event.currentTarget.value)}
      className="relative z-10 mx-1 rounded-md border border-border bg-state-hover/50 px-2 py-1 text-[13px] outline-none transition-colors duration-150 ease-out focus:border-primary"
    />
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_threadList({
    id: "organizer",
    title: "Thread organizer",
    description: "Pinned, your sections, then threads by date, project or status, with search, snooze, peek and reply.",
    component: OrganizerList,
  });
  app.slots.experimental_tab({
    ...SUBAGENT_TAB,
    title: "Subagents",
    icon: "UserRound",
    useVisible: ({ threadId }) => useIsClaudeThread(threadId),
    component: SubagentTab,
  });
  app.slots.experimental_threadAction(openSubagentAction);
  app.slots.experimental_threadAction(snoozeAction);
  app.commands.register({
    id: "search",
    title: "Search threads in the sidebar",
    defaultShortcut: { key: "f", mod: true, alt: true },
    isAvailable: () => mountedList !== null,
    run: () => mountedList?.search(),
  });
  app.commands.register({
    id: "next",
    title: "Next thread that needs you",
    defaultShortcut: { key: "j", mod: true, alt: true },
    isAvailable: () => mountedList !== null,
    run: () => mountedList?.next(),
  });
  app.slots.navPanel({
    id: SUBAGENT_PAGE,
    path: SUBAGENT_PAGE,
    title: "Subagent",
    icon: "UserRound",
    component: SubagentPage,
  });
});
