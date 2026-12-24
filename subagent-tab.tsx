// One Claude Code subagent's prompt, steps and report: a plugin page in the main area (what a
// sidebar row opens), or a tab beside its thread's chat (the open thread's menu, Open subagent;
// only thread actions are handed the thread view's panel, so that is the way in).
import { useEffect, useRef, useSyncExternalStore } from "react";
import {
  Markdown,
  experimental_useAppPanel as useAppPanel,
  experimental_useRpcKeyedQuery as useRpcKeyedQuery,
  experimental_useRpcQuery as useRpcQuery,
  experimental_useSidebarThreads as useSidebarThreads,
  experimental_useTabVisible as useTabVisible,
  useBbContext,
  useBbNavigate,
  type JsonValue,
  type PluginThreadActionRegistration,
} from "@get-bb/plugin-sdk/app";
import { rpcContract } from "./contract";
import { formatDuration, shownSubagentState, subagentsCanRun, type Subagent, type SubagentState } from "./organize";
import { AgentCard } from "./hover-card";
import { ProviderLogo, type StatusLook } from "./orb";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

const CLAUDE_CODE = "claude-code";
/** How often an open, visible view reads its running subagent again. */
const VIEW_REFRESH_MS = 5_000;
export const SUBAGENT_TAB = { id: "subagent", context: { kind: "thread" }, availability: "action" } as const;
/** The page's path under /plugins/threads-manager/. */
export const SUBAGENT_PAGE = "subagent";
/** The page for one subagent; a plain link, so the host routes it in place. */
export const subagentHref = (threadId: string, subagentId: string) =>
  `/plugins/threads-manager/${SUBAGENT_PAGE}/${encodeURIComponent(threadId)}/${encodeURIComponent(subagentId)}`;

export const SUBAGENT_LOOKS: Record<SubagentState, StatusLook> = {
  running: { icon: "Spinner", className: "animate-spin text-sky-500", label: "Subagent running", ring: "orbit" },
  done: { icon: "CircleCheck", className: "text-success-foreground/70", label: "Subagent finished", mark: "Check" },
  failed: { icon: "CircleX", className: "text-destructive-text", label: "Subagent failed or stopped", ring: "broken", mark: "X" },
  started: { icon: "Clock", className: "text-muted-foreground", label: "Subagent started; bb has no newer state", ring: "dots" },
};

/** Claude Code is the provider whose Agent tool runs subagents inside a thread. */
export function useIsClaudeThread(threadId: string): boolean {
  const { threads } = useSidebarThreads();
  return threads.some((t) => t.id === threadId && t.providerId === CLAUDE_CODE);
}

/** The sidebar knows each thread's subagents; the thread action lists them from here. */
let subagentsByThread: ReadonlyMap<string, readonly Subagent[]> = new Map();
let version = 0;
const listeners = new Set<() => void>();
const emit = () => {
  version += 1;
  listeners.forEach((listener) => listener());
};
export const subagentStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  version: () => version,
  setSubagents(next: ReadonlyMap<string, readonly Subagent[]>) {
    subagentsByThread = next;
    emit();
  },
};
const useStoreVersion = () => useSyncExternalStore(subagentStore.subscribe, subagentStore.version);

/**
 * "Open subagent" in the open thread's menus (header, and its sidebar row), choices listing its
 * subagents: opens one in a tab beside the chat. Other threads have no panel to open it in.
 */
export const openSubagentAction: PluginThreadActionRegistration<{ activeThreadId: string | null }> = {
  id: "open-subagent",
  title: "Open subagent",
  icon: "UserRound",
  group: "threads-manager",
  useData: () => {
    useStoreVersion();
    return { activeThreadId: useBbContext().threadId };
  },
  item: ({ thread, data, panel }) => {
    const agents = subagentsByThread.get(thread.id) ?? [];
    if (agents.length === 0 || data.activeThreadId !== thread.id) return null;
    return {
      label: "Open subagent",
      icon: "UserRound",
      choices: { items: [...agents].reverse().map((a) => ({ id: a.id, label: a.label })) },
      run: ({ value }) => {
        const agent = agents.find((a) => a.id === value);
        if (agent) panel.openTab({ tab: SUBAGENT_TAB, params: { subagentId: agent.id }, title: agent.label });
      },
    };
  },
};

export function SubagentTab({ threadId, params }: { threadId: string; params: JsonValue | null }) {
  const visible = useTabVisible();
  const subagentId =
    params !== null && typeof params === "object" && !Array.isArray(params) && typeof params.subagentId === "string"
      ? params.subagentId
      : null;
  return subagentId ? (
    <SubagentView threadId={threadId} subagentId={subagentId} visible={visible} />
  ) : (
    <SubagentList threadId={threadId} />
  );
}

/** The page at /plugins/threads-manager/subagent/<threadId>/<subagentId>. */
export function SubagentPage({ subPath }: { subPath: string }) {
  let ids: string[] = [];
  try {
    ids = subPath.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    // A malformed escape is just an unknown page.
  }
  const [threadId, subagentId] = ids;
  return (
    <div className="h-full overflow-auto p-4 md:p-5">
      <div className="mx-auto w-full max-w-3xl">
        {ids.length === 2 && /^thr_[A-Za-z0-9]+$/.test(threadId!) && /^[A-Za-z0-9_-]{1,100}$/.test(subagentId!) ? (
          <SubagentView threadId={threadId!} subagentId={subagentId!} visible />
        ) : (
          <p className="text-sm text-muted-foreground">Open a subagent from a thread's row in the thread list.</p>
        )}
      </div>
    </div>
  );
}

/** Opened from the panel's new-tab menu: the thread's subagents, each opening its own tab. */
function SubagentList({ threadId }: { threadId: string }) {
  const panel = useAppPanel();
  const key = `${threadId}@tab`;
  const query = useRpcKeyedQuery({ contract: rpcContract, method: "subagents", keys: [key] });
  const agents = [...(query.data?.[key]?.agents ?? [])].reverse();
  if (query.isLoading) return <p className="text-xs text-muted-foreground">Loading…</p>;
  if (agents.length === 0) return <p className="text-xs text-muted-foreground">No Claude Code subagents in this thread.</p>;
  return (
    <ul className="flex flex-col">
      {agents.map((agent) => (
        <li key={agent.id}>
          <button
            type="button"
            onClick={() => panel.openTab({ tab: SUBAGENT_TAB, params: { subagentId: agent.id }, title: agent.label })}
            className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] transition-colors duration-150 ease-out hover:bg-state-hover"
          >
            <Icon name={SUBAGENT_LOOKS[agent.state].icon} className={cn("size-3.5 shrink-0", SUBAGENT_LOOKS[agent.state].className)} aria-hidden />
            <span className="truncate">{agent.label}</span>
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">{agent.steps} steps</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

const STEP_STATES = { running: SUBAGENT_LOOKS.running, failed: { ...SUBAGENT_LOOKS.failed, label: "Failed" } };

/** `visible`: the view shows (its tab is selected, or it is the page), so it may read live. */
function SubagentView({ threadId, subagentId, visible }: { threadId: string; subagentId: string; visible: boolean }) {
  const navigate = useBbNavigate();
  const { threads } = useSidebarThreads();
  const thread = threads.find((t) => t.id === threadId);
  const query = useRpcQuery({ contract: rpcContract, method: "subagentDetail", input: { threadId, subagentId } });
  const detail = query.data;
  const state = detail?.agent ? shownSubagentState(detail.agent, thread ? subagentsCanRun(thread) : false) : null;
  // Read again while it runs and the tab shows; each read continues where the last stopped.
  const refetch = useRef(query.refetch);
  refetch.current = query.refetch;
  const live = visible && state === "running";
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => void refetch.current(), VIEW_REFRESH_MS);
    return () => clearInterval(timer);
  }, [live]);

  if (detail === undefined) {
    return query.error ? (
      <p className="text-xs text-destructive-text">
        Couldn't load this subagent.{" "}
        <button type="button" className="cursor-pointer underline" onClick={() => void query.refetch()}>
          Retry
        </button>
      </p>
    ) : (
      <p className="text-xs text-muted-foreground">Loading…</p>
    );
  }
  if (detail.agent === null || state === null) {
    return <p className="text-xs text-muted-foreground">This thread has no such subagent any more.</p>;
  }
  const { agent, prompt, steps, report } = detail;
  const look = SUBAGENT_LOOKS[state];
  return (
    <div className="flex flex-col gap-4 text-sm">
      <header className="flex flex-col gap-1">
        <div className="flex items-start gap-2">
          <span title={look.label} className="mt-1 flex shrink-0">
            <Icon name={look.icon} className={cn("size-4", look.className)} aria-label={look.label} />
          </span>
          <h2 className="text-[15px] leading-6 font-medium text-foreground">{agent.label}</h2>
        </div>
        <p className="flex flex-wrap items-center gap-x-1 pl-6 text-xs text-muted-foreground">
          {thread ? (
            <AgentCard
              providerId={thread.providerId}
              threadId={threadId}
              subagentId={subagentId}
              trigger={
                <span tabIndex={0} role="img" aria-label="Runs on Claude Code" className="flex size-4 shrink-0 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <ProviderLogo providerId={thread.providerId} />
                </span>
              }
            />
          ) : null}
          <span>{look.label}</span>
          <span aria-hidden>·</span>
          <span>
            {agent.steps} {agent.steps === 1 ? "step" : "steps"}
          </span>
          <span aria-hidden>·</span>
          <span>{formatDuration(agent.durationMs ?? Date.now() - agent.startedAt)}</span>
          <span aria-hidden>·</span>
          <button
            type="button"
            onClick={() => navigate.toThread(threadId)}
            className="max-w-full cursor-pointer truncate underline-offset-2 hover:text-foreground hover:underline"
          >
            in {thread?.displayTitle ?? "its thread"}
          </button>
        </p>
      </header>
      <section className="flex flex-col gap-1.5">
        <h3 className="text-xs font-medium text-muted-foreground">Prompt</h3>
        {prompt ? (
          <div className="max-h-56 overflow-auto rounded-lg bg-state-hover px-2.5 py-2 text-xs leading-5 whitespace-pre-wrap">{prompt}</div>
        ) : (
          <p className="text-xs text-muted-foreground">Not available: Claude Code's transcript of it is not on this machine.</p>
        )}
      </section>
      {report ? (
        <section className="flex flex-col gap-1.5">
          <h3 className="text-xs font-medium text-muted-foreground">Report</h3>
          <Markdown content={report} className="text-[13px]" />
        </section>
      ) : null}
      <section className="flex flex-col gap-1.5">
        <h3 className="text-xs font-medium text-muted-foreground">Steps</h3>
        {steps.length === 0 ? <p className="text-xs text-muted-foreground">None yet.</p> : null}
        <ol className="flex flex-col gap-1">
          {steps.map((step) => {
            // A step still open when its subagent ended never got its result.
            const stepState = step.state === "running" && state !== "running" ? "done" : step.state;
            return step.kind === "message" ? (
              <li key={step.id} className="border-l-2 border-border py-0.5 pl-2.5">
                <Markdown content={step.text} className="text-[13px]" />
              </li>
            ) : (
              <li key={step.id} title={step.full ?? step.text} className="flex min-w-0 items-center gap-2 text-xs leading-5 text-foreground/80">
                <Icon name={step.icon} fallback="Wrench" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate">{step.text}</span>
                {stepState !== "done" ? (
                  <Icon
                    name={STEP_STATES[stepState].icon}
                    className={cn("size-3.5 shrink-0", STEP_STATES[stepState].className)}
                    aria-label={STEP_STATES[stepState].label}
                  />
                ) : null}
              </li>
            );
          })}
        </ol>
      </section>
    </div>
  );
}
