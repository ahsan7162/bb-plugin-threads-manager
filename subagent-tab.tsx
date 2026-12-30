// One Claude Code subagent's report, changed files, steps and prompt: a plugin page in the main area
// (what a sidebar row opens), or a tab beside its thread's chat (the open thread's menu, Open
// subagent; only thread actions are handed the thread view's panel, so that is the way in).
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  experimental_useAppPanel as useAppPanel,
  experimental_useRpcKeyedQuery as useRpcKeyedQuery,
  experimental_useRpcQuery as useRpcQuery,
  experimental_useSidebarThreads as useSidebarThreads,
  experimental_useTabVisible as useTabVisible,
  useBbContext,
  useBbNavigate,
  type JsonValue,
  type PluginRpcResult,
  type PluginThreadActionRegistration,
} from "@get-bb/plugin-sdk/app";
import { rpcContract } from "./contract";
import { ALL_STEPS, changedFilesOf, formatAge, formatTook, isFiltering, matchesStep, shownSubagentState, subagentsCanRun, type Subagent, type SubagentState } from "./organize";
import { Aura, ModelFacts, NowLine, rise } from "./hover-card";
import { Elapsed } from "./live-step";
import { GLOW, ORB_ENTER, ROW_ENTER, SPRING, staggerOf, useListMotion } from "./motion";
import { Orb, textColourOf, type StatusLook } from "./orb";
import { Doc, FileChanges } from "./subagent-doc";
import { Activity, StepFilters, StepList } from "./subagent-steps";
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
    <SubagentList threadId={threadId} visible={visible} />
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
    <div className="h-full overflow-auto p-4 md:p-6">
      <div className="mx-auto w-full max-w-3xl">
        {ids.length === 2 && /^thr_[A-Za-z0-9]+$/.test(threadId!) && /^[A-Za-z0-9_-]{1,100}$/.test(subagentId!) ? (
          // Keyed, so the next subagent starts on its own report and filters.
          <SubagentView key={subagentId} threadId={threadId!} subagentId={subagentId!} visible />
        ) : (
          <Nothing title="No subagent picked" text="Open one from its thread in the thread list." />
        )}
      </div>
    </div>
  );
}

/** Reads again on a timer while something runs in a view that shows, and once more when that stops: how it ended is not read yet. */
export function useRefresh(live: boolean, refetch: () => unknown, every = VIEW_REFRESH_MS) {
  const latest = useRef(refetch);
  latest.current = refetch;
  const wasLive = useRef(live);
  useEffect(() => {
    if (wasLive.current && !live) void latest.current();
    wasLive.current = live;
    if (!live) return;
    const timer = setInterval(() => void latest.current(), every);
    return () => clearInterval(timer);
  }, [live, every]);
}

/** It has no thread, so no logo of its own: a person says subagent. */
const PERSON = <Icon name="UserRound" fallback="ChildThread" className="size-full" />;
const stepCount = (n: number) => `${n} ${n === 1 ? "step" : "steps"}`;
const ago = (time: number) => formatAge(Date.now() - time).replace(/^now$/, "just now").replace(/\d\w$/, "$& ago");

/** Where there is nothing to show, says so with the same avatar, at rest. */
export function Nothing({ title, text, face = PERSON, children }: { title: string; text: string; face?: ReactNode; children?: ReactNode }) {
  return (
    <div className="group/row flex flex-col items-center gap-1 px-4 py-14 text-center [--orb:64px]">
      <span aria-hidden>
        <Orb look={{ icon: "", className: "text-muted-foreground", label: title, ring: "dots" }}>{face}</Orb>
      </span>
      <p {...rise(0)} className={cn("mt-4 text-sm font-medium", rise(0).className)}>
        {title}
      </p>
      <p style={rise(1).style} className={cn("max-w-xs text-xs leading-5 text-balance text-muted-foreground", rise(1).className)}>
        {text}
      </p>
      {children}
    </div>
  );
}

/** What can be done about it. */
export function NothingButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="mt-3 cursor-pointer rounded-full bg-state-hover px-3.5 py-1.5 text-xs font-medium transition-[scale,background-color] duration-150 hover:bg-state-active active:scale-95"
    >
      {children}
    </button>
  );
}

export function LoadFailed({ what, retry }: { what: string; retry: () => unknown }) {
  return (
    <Nothing title={`Couldn't load ${what}`} text="bb or this plugin did not answer.">
      <NothingButton onClick={() => void retry()}>Retry</NothingButton>
    </Nothing>
  );
}

export function Loading({ heights }: { heights: readonly number[] }) {
  return (
    <div role="status" aria-label="Loading" className="flex flex-col gap-3">
      {heights.map((height, i) => (
        <span key={i} style={{ height, animationDelay: `${i * 120}ms` }} className="animate-pulse rounded-2xl bg-state-hover motion-reduce:animate-none" />
      ))}
    </div>
  );
}

/** Opened from the panel's new-tab menu: the thread's subagents, each opening its own tab. */
function SubagentList({ threadId, visible }: { threadId: string; visible: boolean }) {
  const panel = useAppPanel();
  const thread = useSidebarThreads().threads.find((t) => t.id === threadId);
  const list = useRef<HTMLDivElement>(null);
  const glow = useRef<HTMLDivElement>(null);
  const motion = useListMotion(list, glow);
  const key = `${threadId}@tab`;
  const query = useRpcKeyedQuery({ contract: rpcContract, method: "subagents", keys: [key] });
  const canRun = thread ? subagentsCanRun(thread) : false;
  const agents = [...(query.data?.[key]?.agents ?? [])].reverse().map((agent) => ({ ...agent, state: shownSubagentState(agent, canRun) }));
  // Its thread can start another one at any time while it works.
  useRefresh(visible && canRun, query.refetch);
  if (query.data?.[key] === undefined) return query.error ? <LoadFailed what="the subagents" retry={query.refetch} /> : <Loading heights={[52, 52, 52]} />;
  if (agents.length === 0) return <Nothing title="No subagents yet" text="When Claude hands part of the work to a subagent, it shows up here." />;
  return (
    <div ref={list} {...motion} className="relative flex flex-col gap-0.5 text-sm [--ground:var(--background)] [--orb:34px]">
      <div ref={glow} aria-hidden style={{ opacity: 0 }} className={GLOW} />
      {agents.map((agent, i) => {
        const look = SUBAGENT_LOOKS[agent.state];
        return (
          <button
            key={agent.id}
            type="button"
            data-glide={agent.id}
            data-glow=""
            onClick={() => panel.openTab({ tab: SUBAGENT_TAB, params: { subagentId: agent.id }, title: agent.label })}
            style={{ ["--stagger" as string]: staggerOf(i) }}
            className={cn(
              "group/row relative flex w-full cursor-pointer items-center gap-3.5 rounded-xl px-2.5 py-2.5 text-left transition-[scale] duration-200 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-ring",
              SPRING,
              ROW_ENTER,
            )}
          >
            <span data-orb="" className="shrink-0 transition-[scale] duration-200 ease-out">
              <span className={cn("flex", ORB_ENTER)}>
                <Orb look={look}>{PERSON}</Orb>
              </span>
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[13px] leading-5 font-medium">{agent.label}</span>
              <span className="mt-0.5 truncate text-xs leading-4 text-muted-foreground">
                {stepCount(agent.steps)} · {agent.state === "running" ? "running" : ago(agent.startedAt + (agent.durationMs ?? 0))}
              </span>
            </span>
            <Duration agent={agent} className={cn("shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums", agent.state === "running" ? "bg-sky-500/12 text-sky-500" : "text-muted-foreground")} />
          </button>
        );
      })}
    </div>
  );
}

/** Ticks while it runs. Nothing when bb never saw it end: the time would only count up. */
function Duration({ agent, className }: { agent: Subagent; className?: string }) {
  if (agent.state === "started") return null;
  return <span className={className}>{agent.durationMs === null ? <Elapsed since={agent.startedAt} format={formatTook} /> : formatTook(agent.durationMs)}</span>;
}

/** `visible`: the view shows (its tab is selected, or it is the page), so it may read live. */
function SubagentView({ threadId, subagentId, visible }: { threadId: string; subagentId: string; visible: boolean }) {
  const { threads } = useSidebarThreads();
  const thread = threads.find((t) => t.id === threadId);
  const query = useRpcQuery({ contract: rpcContract, method: "subagentDetail", input: { threadId, subagentId } });
  const detail = query.data;
  const state = detail?.agent ? shownSubagentState(detail.agent, thread ? subagentsCanRun(thread) : false) : null;
  const live = visible && state === "running";
  // Each read continues where the last one stopped.
  useRefresh(live, query.refetch);
  if (detail === undefined) return query.error ? <LoadFailed what="this subagent" retry={query.refetch} /> : <Loading heights={[220, 44, 160]} />;
  if (detail.agent === null || state === null) return <Nothing title="It is gone" text="This thread has no such subagent any more." />;
  return <SubagentDetail threadId={threadId} threadTitle={thread?.displayTitle ?? "its thread"} agent={{ ...detail.agent, state }} live={live} detail={detail} />;
}

const PARTS = [
  { id: "report", label: "Report" },
  { id: "files", label: "Files" },
  { id: "steps", label: "Steps" },
  { id: "prompt", label: "Prompt" },
] as const;
type Part = (typeof PARTS)[number]["id"];

function SubagentDetail({
  threadId,
  threadTitle,
  agent,
  live,
  detail: { prompt, report, ...detail },
}: {
  threadId: string;
  threadTitle: string;
  /** Its state as shown. */
  agent: Subagent;
  live: boolean;
  detail: PluginRpcResult<(typeof rpcContract)["subagentDetail"]>;
}) {
  const navigate = useBbNavigate();
  const id = useId();
  const running = agent.state === "running";
  // A step still open when its subagent ended never got its result.
  const steps = running ? detail.steps : detail.steps.map((step) => (step.state === "running" ? { ...step, state: "done" as const } : step));
  const files = changedFilesOf(steps);
  // Chosen once: a report that comes while you read the steps marks its tab and leaves you there.
  const [part, setPart] = useState<Part>(report ? "report" : "steps");
  const [reportSeen, setReportSeen] = useState(report !== null);
  const [filter, setFilter] = useState(ALL_STEPS);
  const [target, setTarget] = useState<{ id: string } | null>(null);
  // Its thread can go quiet before the end is read, so it may pass through "started" on the way to done.
  const seenRunning = useRef(false);
  const [justDone, setJustDone] = useState(false);
  useEffect(() => {
    if (running) seenRunning.current = true;
    else if (seenRunning.current && agent.state === "done") setJustDone(true);
  }, [agent.state, running]);
  const parts = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  // Deep in one part or list, the next one still opens at its start.
  const toStart = () => {
    const [list, bar] = [panel.current!, parts.current!];
    if (list.getBoundingClientRect().top >= bar.getBoundingClientRect().bottom) return;
    // The bar sticks 24px down, below its scroller's padding.
    list.style.scrollMarginTop = `${bar.offsetHeight + 24}px`;
    list.scrollIntoView({ block: "start" });
  };
  const show = (next: Part) => {
    toStart();
    setPart(next);
    setTarget(null);
    if (next === "report") setReportSeen(report !== null);
  };
  const model = useRpcQuery({ contract: rpcContract, method: "modelInfo", input: { threadId, providerId: CLAUDE_CODE, subagentId: agent.id } });
  // It is in the transcript only once the subagent has answered.
  useRefresh(live && model.data?.model === null, model.refetch);
  const look = SUBAGENT_LOOKS[agent.state];
  const colour = textColourOf(look.className);
  const latest = steps[steps.length - 1];
  const ended = agent.durationMs === null ? null : agent.startedAt + agent.durationMs;
  return (
    <div className="@container flex flex-col gap-5 text-sm [--ground:var(--background)]">
      {/* Above the switch below it, whose cover would hide its lower edge. */}
      <header className="group/row relative z-30 overflow-hidden rounded-2xl border border-border bg-card shadow-sm [--ground:var(--card)]">
        <Aura className={colour} />
        <div className="relative flex items-center gap-4 p-4 [--orb:56px] @lg:gap-6 @lg:p-6 @lg:[--orb:76px]">
          <span className="flex shrink-0 animate-[tl-pop_520ms_cubic-bezier(0.22,1,0.36,1)_backwards] motion-reduce:animate-none">
            {/* This big, a finished one gets its ring too: it closes as the page opens. */}
            <Orb look={agent.state === "done" ? { ...look, ring: "full" } : look} burst={justDone}>
              {PERSON}
            </Orb>
          </span>
          <div {...rise(0)} className={cn("min-w-0 flex-1", rise(0).className)}>
            <h2 className="text-base leading-6 font-semibold tracking-tight text-balance @lg:text-xl @lg:leading-7">{agent.label}</h2>
            <p className={cn("mt-1 text-xs leading-4 font-medium", colour)}>
              {look.label}
              {ended === null ? null : `, ${ago(ended)}`}
            </p>
            <button
              type="button"
              onClick={() => navigate.toThread(threadId)}
              className="group/thread mt-2 -ml-2 flex max-w-full cursor-pointer items-center gap-1.5 rounded-full px-2 py-1 text-xs leading-4 text-muted-foreground transition-colors duration-150 hover:bg-state-hover hover:text-foreground"
            >
              <span className="truncate">in {threadTitle}</span>
              <Icon name="ArrowRight" className={cn("size-3 shrink-0 transition-transform duration-300 group-hover/thread:translate-x-1 motion-reduce:transition-none", SPRING)} aria-hidden />
            </button>
          </div>
        </div>
        {running ? <NowLine step={latest ? (latest.about ?? `${latest.verb} ${latest.text.split("\n", 1)[0]}`.trim()) : "Getting started"} className="@lg:mx-6 @lg:mb-5" /> : null}
        <div style={rise(1).style} className={cn("relative flex flex-wrap items-start gap-x-8 gap-y-3 border-t border-border px-4 py-3.5 @lg:px-6", rise(1).className)}>
          {agent.state === "started" ? null : (
            <Stat label={running ? "Running for" : "Took"}>
              <Duration agent={agent} />
            </Stat>
          )}
          <Stat label="Steps">
            <span key={agent.steps} className="inline-block animate-in fade-in slide-in-from-bottom-2 duration-250 motion-reduce:[--tw-enter-translate-y:0]">
              {agent.steps}
            </span>
          </Stat>
          <div className="min-w-0">
            <ModelFacts providerId={CLAUDE_CODE} info={model.data} />
          </div>
        </div>
        <div style={rise(2).style} className={cn("relative border-t border-border px-4 py-4 empty:hidden @lg:px-6", rise(2).className)}>
          <Activity
            steps={steps}
            filter={filter}
            onFilter={(next) => {
              setFilter(next);
              show("steps");
            }}
            onPick={(step) => {
              if (!matchesStep(step, filter)) setFilter(ALL_STEPS);
              setPart("steps");
              setTarget({ id: step.id });
            }}
          />
        </div>
      </header>
      {/* It sticks below its scroller's padding, so its ground reaches up over that gap. */}
      <div ref={parts} className="sticky top-0 z-20 -my-2 bg-(--ground) py-2 before:absolute before:inset-x-0 before:bottom-full before:h-6 before:bg-(--ground)">
        <div
          role="tablist"
          aria-label="Subagent"
          onKeyDown={(event) => {
            const by = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
            if (by === 0) return;
            const next = PARTS[(PARTS.findIndex((p) => p.id === part) + by + PARTS.length) % PARTS.length]!;
            show(next.id);
            document.getElementById(`${id}-${next.id}`)?.focus();
          }}
          className="relative grid grid-cols-4 rounded-xl border border-border p-0.5 text-xs"
        >
          <span
            aria-hidden
            style={{ transform: `translateX(${PARTS.findIndex((p) => p.id === part) * 100}%)` }}
            className="absolute inset-y-0.5 left-0.5 w-[calc((100%-4px)/4)] rounded-[10px] bg-state-active transition-transform duration-350 ease-[cubic-bezier(0.34,1.4,0.64,1)] motion-reduce:transition-none"
          />
          {PARTS.map(({ id: one, label }) => (
            <button
              key={one}
              id={`${id}-${one}`}
              type="button"
              role="tab"
              aria-selected={part === one}
              aria-controls={`${id}-panel`}
              tabIndex={part === one ? 0 : -1}
              onClick={() => show(one)}
              className={cn(
                "relative flex cursor-pointer items-center justify-center gap-1.5 rounded-lg px-1 py-2 font-medium text-muted-foreground transition-[color,scale] duration-150 ease-out hover:text-foreground active:scale-95",
                part === one && "text-foreground",
              )}
            >
              {label}
              {one === "files" && files.length > 0 ? <span className="tabular-nums opacity-70"> {files.length}</span> : null}
              {one === "report" && report !== null && !reportSeen ? (
                <span className="size-2 rounded-full bg-success-foreground animate-[tl-pop_420ms_cubic-bezier(0.22,1,0.36,1)_both] motion-reduce:animate-none" role="img" aria-label="new" />
              ) : null}
            </button>
          ))}
        </div>
        {part === "steps" && steps.length > 0 ? (
          <div className="relative mt-2">
            <StepFilters
              steps={steps}
              filter={filter}
              onFilter={(next) => {
                toStart();
                setFilter(next);
                setTarget(null);
              }}
            />
          </div>
        ) : null}
      </div>
      <div
        key={part}
        ref={panel}
        id={`${id}-panel`}
        role="tabpanel"
        aria-labelledby={`${id}-${part}`}
        className="animate-[tl-rise_320ms_cubic-bezier(0.22,1,0.36,1)_both] motion-reduce:animate-none"
      >
        {part === "steps" ? (
          steps.length > 0 && !steps.some((step) => matchesStep(step, filter)) ? (
            <Nothing title="No steps match" text="Pick fewer filters, or try another word." />
          ) : steps.length > 0 ? (
            <StepList key={String(isFiltering(filter))} threadId={threadId} subagentId={agent.id} steps={steps} filter={filter} target={target} />
          ) : (
            <Nothing title={running ? "No steps yet" : "No steps"} text={running ? "The first one shows here in a moment." : "bb has none stored for this subagent."} />
          )
        ) : part === "report" ? (
          report ? (
            <Doc text={report} threadId={threadId} subagentId={agent.id} steps={steps} />
          ) : (
            <Nothing title="No report" text={running ? "It writes one when it finishes." : "It ended without one."} />
          )
        ) : part === "files" ? (
          files.length > 0 ? (
            <FileChanges files={files} threadId={threadId} subagentId={agent.id} />
          ) : (
            <Nothing title="No files changed" text={running ? "One shows here once it is edited." : "It edited none with its own tools. A command may have."} />
          )
        ) : prompt ? (
          <Doc asIs text={prompt} threadId={threadId} subagentId={agent.id} steps={steps} />
        ) : (
          <Nothing title="Prompt not available" text="Claude Code's transcript of it is not on this machine." />
        )}
      </div>
    </div>
  );
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="shrink-0">
      <p className="text-xs leading-4 text-muted-foreground">{label}</p>
      <p className="mt-0.5 text-base leading-6 font-semibold tracking-tight tabular-nums">{children}</p>
    </div>
  );
}
