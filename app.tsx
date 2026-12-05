// bb-plugin-threads-manager frontend: a replacement sidebar thread list.
// Pinned, then your custom sections, then the rest by date or by project/repo.
// Rows show status as bb's themed glyph and a pull request badge, icons only.
import { useEffect, useMemo, useRef, useState, type ComponentPropsWithRef, type ReactNode } from "react";
import * as HoverCard from "@radix-ui/react-hover-card";
import {
  ThreadTitle,
  UrlLink,
  definePluginApp,
  experimental_THREAD_ACTION_GROUPS as THREAD_ACTION_GROUPS,
  experimental_ThreadActionsContextMenu as ThreadActionsContextMenu,
  experimental_ThreadActionsMenu as ThreadActionsMenu,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_useRpcKeyedQuery as useRpcKeyedQuery,
  experimental_useSidebarThreadSplit as useSidebarThreadSplit,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbNavigate,
  useSdk,
  useSidebarThreadRowStatus,
  type PluginSidebarSection,
  type PluginSidebarThread,
  type PluginThreadActionTarget,
  type PluginThreadActionsInlineItem,
  type PluginThreadListProps,
} from "@get-bb/plugin-sdk/app";
import { githubPrStatus, rpcContract, type PullRequest } from "./contract";
import {
  agentNodes,
  badgeSince,
  buildLayout,
  foldKey,
  foldPathTo,
  formatAge,
  formatClock,
  formatDuration,
  isWorkflowWorker,
  parsePrUrl,
  prDetailKey,
  prSignals,
  prsKey,
  repoKey,
  rowBadge,
  shownSubagentState,
  subagentsCanRun,
  summarizeAgents,
  threadIdOfRepoKey,
  type AgentKind,
  type BadgeTone,
  type RowBadge,
  type AgentSummary,
  type GroupBy,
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
import { ProviderBadge } from "./provider-badge";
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
const isGroupBy = (value: unknown): value is GroupBy => value === "date" || value === "project";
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

/** Choice id for "No section" in the Move to section menu. */
const NO_SECTION = "__none__";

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

function toTarget(thread: PluginSidebarThread): PluginThreadActionTarget {
  return {
    id: thread.id,
    projectId: thread.projectId,
    parentThreadId: thread.parentThreadId,
    archivedAt: thread.archivedAt,
    pinnedAt: thread.pinnedAt,
    sectionId: thread.sectionId,
    isUnread: thread.isUnread,
    status: thread.status,
    environment: thread.environment?.id
      ? { id: thread.environment.id, path: thread.environment.path }
      : null,
  };
}

interface ListContext {
  activeThreadId: string | null;
  onNavigate: () => void;
  sections: readonly PluginSidebarSection[];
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
}

function OrganizerList({ activeThreadId, activeProjectId, onNavigate }: PluginThreadListProps) {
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

  const projectNames = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);
  const context: ListContext = {
    activeThreadId,
    onNavigate,
    sections,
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
  };
  // What wants a look, one bucket per thread by bb's indicator (workflow agents report through their owner).
  const stats = [
    { key: "needs", label: "need you", className: "text-warning-text", kinds: ["waiting-for-input"] },
    { key: "failed", label: "failed", className: "text-destructive-text", kinds: ["unread-error", "queued-failed"] },
    { key: "running", label: "running", className: "text-sky-500", kinds: ["runtime", "background-agent", "background-command", "workflow"] },
    { key: "unread", label: "unread", className: "text-primary", kinds: null },
  ]
    .map((stat) => {
      const match = (t: PluginSidebarThread) =>
        stat.kinds ? stat.kinds.includes(t.indicator) : t.isUnread && !BUCKETED.has(t.indicator);
      return { ...stat, match, n: looked.filter(match).length };
    })
    .filter((stat) => stat.n > 0);
  // A focus whose last thread left clears itself, so the list never sticks on an empty filter.
  const focused = stats.find((stat) => stat.key === focus) ?? null;
  const layout = buildLayout(focused ? visible.filter(focused.match) : visible, sections, {
    now: context.now,
    groupBy,
    labelOf: context.labelOf,
  });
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

  return (
    <div className="flex flex-col gap-5 px-2 pt-1 pb-4 text-sm">
      <div className="flex flex-col gap-2.5">
      <div className="flex items-center gap-1 px-1">
        <div className="flex rounded-lg border border-border bg-state-hover/50 p-0.5 text-xs" role="radiogroup" aria-label="Group threads by">
          {(["date", "project"] as const).map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={groupBy === option}
              onClick={() => setGroupBy(option)}
              className={cn(
                "flex items-center gap-1.5 rounded-md px-2 py-1 font-medium text-muted-foreground transition-colors duration-150 ease-out hover:text-foreground",
                groupBy === option && "bg-state-active text-foreground shadow-sm",
              )}
            >
              <Icon name={option === "date" ? "Clock" : "Folder"} className="size-3.5" aria-hidden />
              {option === "date" ? "Date" : "Project"}
            </button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-0.5">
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
      </div>
      {/* Meter: each bucket's share of the list; the grey rest is quiet threads. */}
      <div className="mx-2 flex h-1 gap-0.5 overflow-hidden rounded-full" aria-hidden>
        {stats.map((stat) => (
          <span
            key={stat.key}
            style={{ flexGrow: stat.n }}
            className={cn(
              "rounded-full bg-current transition-[flex-grow,opacity] duration-300 ease-out",
              stat.className,
              focused && focused.key !== stat.key && "opacity-30",
            )}
          />
        ))}
        <span
          style={{ flexGrow: Math.max(looked.length - stats.reduce((n, stat) => n + stat.n, 0), 0) }}
          className="rounded-full bg-border transition-[flex-grow] duration-300 ease-out"
        />
      </div>
      <div className="flex flex-wrap items-center gap-x-1 gap-y-1 px-1 font-mono text-[11px] leading-4 text-muted-foreground">
        {stats.map((stat) => (
          <button
            key={stat.key}
            type="button"
            aria-pressed={focused?.key === stat.key}
            title={focused?.key === stat.key ? "Show all threads" : `Show only threads that ${stat.key === "needs" ? "need you" : stat.key === "unread" ? "are unread" : stat.label}`}
            onClick={() => setFocus(focused?.key === stat.key ? null : stat.key)}
            className={cn(
              "flex items-center gap-1.5 rounded-md border border-transparent px-1.5 py-0.5 transition-colors duration-150 ease-out hover:bg-state-hover hover:text-foreground",
              focused?.key === stat.key && "border-border bg-state-active text-foreground",
            )}
          >
            <span className={cn("size-1.5 rounded-full bg-current", stat.className)} aria-hidden />
            <span>
              <span className="text-foreground tabular-nums">{stat.n}</span> {stat.label}
            </span>
          </button>
        ))}
        {stats.length === 0 ? <span className="px-1.5 py-0.5">all quiet</span> : null}
        <span className="ml-auto px-1.5 tabular-nums">
          {looked.length} {looked.length === 1 ? "thread" : "threads"}
        </span>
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

      {layout.pinned.length > 0 ? (
        <GroupView id="pinned" label="Pinned" nodes={layout.pinned} collapsed={collapsed} toggle={toggle} context={context} />
      ) : null}
      {layout.sections.map((group) => (
        <GroupView
          key={group.key}
          id={`section:${group.key}`}
          label={group.label}
          nodes={group.nodes}
          collapsed={collapsed}
          toggle={toggle}
          context={context}
          section={{
            rename: (name) => void sdk.threadSections.update({ id: group.key, name }),
            remove: () => void sdk.threadSections.delete({ id: group.key }),
            newThread: () => newThreadIn(group.key),
          }}
        />
      ))}
      {layout.rest.map((group) => (
        <GroupView
          key={`${groupBy}:${group.key}`}
          id={`${groupBy}:${group.key}`}
          label={group.label}
          nodes={group.nodes}
          collapsed={collapsed}
          toggle={toggle}
          context={context}
        />
      ))}
      {visible.length === 0 ? (
        <p className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground">
          <Icon name="ListView" className="size-4" aria-hidden />
          No threads yet. Start one with New thread.
        </p>
      ) : null}
    </div>
  );
}

function GroupView({
  id,
  label,
  nodes,
  collapsed,
  toggle,
  context,
  section,
}: {
  id: string;
  label: string;
  nodes: TreeNode<PluginSidebarThread>[];
  collapsed: readonly string[];
  toggle: (id: string) => void;
  context: ListContext;
  section?: { rename: (name: string) => void; remove: () => void; newThread: () => void };
}) {
  const [renaming, setRenaming] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const isCollapsed = collapsed.includes(id);
  return (
    <section className="flex flex-col gap-0.5">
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
        <div className="group/header flex h-7 items-center gap-2 px-2">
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
          <span className="h-px min-w-2 flex-1 bg-border" aria-hidden />
          {section ? (
            <div className="flex items-center gap-0.5 opacity-0 transition-opacity duration-150 ease-out group-hover/header:opacity-100 focus-within:opacity-100">
              <HeaderButton icon="Plus" label={`New thread in ${label}`} onClick={section.newThread} />
              <HeaderButton icon="Edit" label={`Rename ${label}`} onClick={() => setRenaming(true)} />
              <HeaderButton
                icon="Trash2"
                label={confirmDelete ? `Click again to delete ${label}` : `Delete ${label} (threads stay)`}
                className={confirmDelete ? "text-destructive-text" : undefined}
                onClick={() => (confirmDelete ? section.remove() : setConfirmDelete(true))}
                onBlur={() => setConfirmDelete(false)}
              />
            </div>
          ) : null}
          <span
            className="shrink-0 font-mono text-[11px] text-muted-foreground/70 tabular-nums"
            aria-label={`${nodes.length} ${nodes.length === 1 ? "thread" : "threads"}`}
          >
            {nodes.length}
          </span>
        </div>
      )}
      {isCollapsed ? null : nodes.length === 0 && section ? (
        <p className="mx-1 rounded-lg border border-dashed border-border px-2.5 py-2 text-xs text-muted-foreground/80">
          Move threads here from a thread's menu.
        </p>
      ) : (
        nodes.map((node, index) => <RowTree key={node.thread.id} node={node} index={index} context={context} />)
      )}
    </section>
  );
}

function HeaderButton({
  icon,
  label,
  className,
  onClick,
  onBlur,
}: {
  icon: string;
  label: string;
  className?: string;
  onClick: () => void;
  onBlur?: () => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      onBlur={onBlur}
      className={cn(
        "rounded p-0.5 text-muted-foreground transition-colors duration-150 ease-out hover:bg-state-hover hover:text-foreground",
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
    ? { look: STATUS_LOOKS["waiting-for-input"]!, text: `${summary.needs} needs you` }
    : summary.failed
      ? { look: FAILED, text: `${summary.failed} failed` }
      : summary.running
        ? { look: RUNNING, text: `${summary.running} running` }
        : null;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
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
          <span className={textColourOf(state.look.className)}>{state.text}</span>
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
  const target = toTarget(thread);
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
  const inline: PluginThreadActionsInlineItem[] = [
    {
      key: "move-to-section",
      group: THREAD_ACTION_GROUPS.organize,
      action: {
        label: "Move to section",
        icon: "MoveTo",
        disabled: context.sections.length === 0,
        choices: {
          items: [
            { id: NO_SECTION, label: "No section", selected: thread.sectionId === null },
            ...context.sections.map((s) => ({ id: s.id, label: s.name, selected: thread.sectionId === s.id })),
          ],
        },
        run: ({ value }) =>
          void sdk.threads.update({ threadId: thread.id, sectionId: value && value !== NO_SECTION ? value : null }),
      },
    },
  ];
  const requestRename = () => setRenaming(true);

  return (
    <ThreadActionsContextMenu thread={target} inline={inline} requestRename={requestRename} disabled={renaming}>
      <div
        className={cn(
          "group/row relative flex items-start gap-2.5 rounded-lg border px-2 transition-colors duration-150 ease-out",
          // Workflow agents come by the dozen: one line each, tighter.
          kind === "workflow" ? "py-1.5" : "py-2",
          // The open thread: filled, outlined, and marked by an accent bar on its left edge.
          thread.id === context.activeThreadId
            ? "border-border bg-linear-to-r from-primary/15 via-state-active to-state-active before:absolute before:inset-y-2 before:-left-px before:w-0.5 before:rounded-full before:bg-primary before:shadow-[0_0_8px_var(--primary)]"
            : "border-transparent hover:bg-state-hover",
          ROW_ENTER,
        )}
        style={{ ["--stagger" as string]: staggerOf(index) }}
      >
        <StatusIcon thread={thread} />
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
              onClick={context.onNavigate}
              aria-label={thread.displayTitle}
              data-sidebar-thread-shortcut-target=""
              data-sidebar-thread-id={thread.id}
              className={cn(
                "min-w-0 flex-1 truncate text-[13px] leading-5 after:absolute after:inset-0 after:content-['']",
                thread.isUnread
                  ? "font-medium text-foreground"
                  : kind === null
                    ? "text-foreground/90"
                    : "text-foreground/80",
              )}
            >
              <ThreadTitle threadId={thread.id} />
            </a>
            {/* State pill, or an idle read thread's activity age; they make way for the actions menu on hover or focus. */}
            <span className="flex shrink-0 items-center font-mono text-[11px] leading-5 text-muted-foreground/80 tabular-nums transition-opacity duration-150 ease-out group-focus-within/row:opacity-0 group-hover/row:opacity-0 group-has-[[data-state=open]]/row:opacity-0">
              {badge ? (
                <StatePill badge={badge} since={since} />
              ) : (
                <span title={`Last activity ${new Date(thread.latestAttentionAt).toLocaleString()}`}>
                  {formatAge(context.now - thread.latestAttentionAt)}
                </span>
              )}
            </span>
            </div>
          )}
          <div className="mt-1 flex min-w-0 items-center gap-1.5 text-xs leading-4 text-muted-foreground">
            <ProviderBadge providerId={thread.providerId} threadId={thread.id} />
            {kind === "spawned" || kind === "fork" ? (
              <Icon name={KINDS[kind].icon} className="size-3.5 shrink-0" aria-hidden />
            ) : null}
            {/* By project the line names the branch; skip it when the PR line below says the same. */}
            {subtitle && subtitle !== prs[0]?.headRefName ? (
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
            <div className="mt-1 flex min-w-0">
              <PrSummary prs={prs} myPrs={context.myPrs} onNavigate={context.onNavigate} />
            </div>
          ) : null}
        </div>
        <ThreadActionsMenu
          thread={target}
          inline={inline}
          requestRename={requestRename}
          align="end"
          trigger={(props) => (
            <button
              {...props}
              type="button"
              aria-label="Thread actions"
              className="absolute top-1.5 right-1.5 z-10 rounded-md p-1 text-muted-foreground opacity-0 transition-[opacity,color,background-color] duration-150 ease-out hover:bg-state-hover hover:text-foreground group-hover/row:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
            >
              <Icon name="MoreHorizontal" className="size-4" aria-hidden />
            </button>
          )}
        />
      </div>
    </ThreadActionsContextMenu>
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
const BADGE_LOOKS: Record<BadgeTone, { icon: string | null; className: string }> = {
  running: { icon: "Spinner", className: "text-sky-500" },
  warning: { icon: "AlertTriangle", className: "text-warning-text" },
  pending: { icon: "Clock", className: "text-muted-foreground" },
  error: { icon: "CircleX", className: "text-destructive-text" },
  success: { icon: null, className: "text-success-foreground" },
};
/** Each row's badge and when it began; module-level so it outlives the list remounting. */
const BADGE_SINCE = new Map<string, { state: string; at: number }>();

/** Elapsed time while running, the local time it began otherwise, on a pill tinted by state. */
function StatePill({ badge, since }: { badge: RowBadge; since: number }) {
  const look = BADGE_LOOKS[badge.tone];
  const running = badge.tone === "running";
  return (
    <span
      title={`${badge.label} since ${new Date(since).toLocaleString()}`}
      className={cn("relative flex items-center gap-1 rounded-full px-1.5", look.className)}
    >
      <span className="absolute inset-0 rounded-full bg-current opacity-10" aria-hidden />
      {look.icon ? (
        <Icon
          name={look.icon}
          className={cn("relative size-3", running && "animate-spin motion-reduce:animate-none")}
          aria-hidden
        />
      ) : (
        <span className="relative size-1.5 rounded-full bg-current" aria-hidden />
      )}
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
      onClick={context.onNavigate}
      aria-label={`${agent.label}: ${look.label}, ${steps}, ${duration}. Opens its prompt, steps and report`}
      className={cn(
        // Padding stands in for the other rows' 1px border, so the tree's rail lines up.
        "relative flex cursor-pointer items-start gap-2.5 rounded-lg p-[9px] transition-colors duration-150 ease-out hover:bg-state-hover focus-visible:outline-2 focus-visible:outline-ring",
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
    description: "Pinned, your sections, then threads by date or project, with status and PR icons.",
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
  app.slots.navPanel({
    id: SUBAGENT_PAGE,
    path: SUBAGENT_PAGE,
    title: "Subagent",
    icon: "UserRound",
    component: SubagentPage,
  });
});
