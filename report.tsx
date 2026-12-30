// The daily report: a page on what the agents did today, yesterday or over the last 30 days, and
// the line in the thread list that says yesterday's is ready. Days are worked out when the page is
// opened; of a finished one the server keeps a small record for a month.
import { useEffect, useId, useRef, useState, type PointerEvent, type ReactNode } from "react";
import {
  experimental_useRpcMutation as useRpcMutation,
  experimental_useRpcQuery as useRpcQuery,
  experimental_useSidebarThreads as useSidebarThreads,
  useBbNavigate,
  useSettings,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { MONTH_DAYS, rpcContract, type DayReport, type ThreadPr } from "./contract";
import { Aura, rise } from "./hover-card";
import { ROW_ENTER, SPRING, staggerOf } from "./motion";
import { FAILED, Sparks, STATUS_LOOKS, ThreadOrb } from "./orb";
import {
  buildLayout,
  dayOf,
  formatAge,
  formatClock,
  formatDuration,
  isWorkflowWorker,
  lanesOf,
  newTokens,
  prVerdict,
  splitSnoozed,
  threadsIn,
  urgencyOf,
  waitsOnMe,
  type Day,
  type ToDo,
} from "./organize";
import { PrLink, useMyPrsAvailable } from "./pull-requests";
import { MonthView } from "./report-month";
import {
  CARD,
  CARD_LINK,
  COMPACT,
  COUNTS,
  DATE,
  Dial,
  FactHeads,
  Facts,
  Go,
  KnownThreads,
  many,
  Meter,
  Moon,
  NO_MODEL,
  NO_RUNS,
  PERCENT,
  PrDisc,
  PrRow,
  Quiet,
  ROW,
  Section,
  Shares,
  SHORT_DATE,
  slide,
  Sun,
  ThreadFacts,
  ThreadRow,
  Tile,
  TILES,
  useWay,
  WHOLE,
  type Count,
} from "./report-parts";
import { useSnoozes } from "./snooze";
import { Chip } from "./subagent-steps";
import { LoadFailed, Loading, Nothing, NothingButton, useRefresh } from "./subagent-tab";
import { REDUCED_MOTION_QUERY } from "@/components/ui/hooks/use-media-query";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

/** The page's path under /plugins/threads-manager/. */
export const REPORT_PAGE = "report";
/** bb takes in once, as it loads the plugin, whether a page has an icon, and settings cannot be read yet then. So the browser remembers what the setting was. */
const OFF_KEY = "thread-organizer:report-off";
const wasOff = () => {
  try {
    return localStorage.getItem(OFF_KEY) !== null;
  } catch {
    return false;
  }
};
/** Whether this window shows no icon for the page. */
export const ICON_HIDDEN = wasOff();
/** Remembers the setting, and offers to load bb again when it is switched and the icon has to follow. */
export function ReportSwitch() {
  const on = useSettings().values?.dailyReport;
  const before = useRef(on);
  useEffect(() => {
    if (typeof on !== "boolean") return;
    try {
      if (on) localStorage.removeItem(OFF_KEY);
      else localStorage.setItem(OFF_KEY, "1");
    } catch {
      // Without storage the icon stays, and its page says that the report is off.
    }
    if (on !== ICON_HIDDEN) toast.dismiss(OFF_KEY);
    else if (before.current !== undefined && wasOff() !== on)
      toast(`The daily report is ${on ? "on" : "off"}`, {
        id: OFF_KEY,
        description: `Its icon ${on ? "comes back" : "goes"} when bb reloads.`,
        duration: 12_000,
        action: { label: "Reload", onClick: () => location.reload() },
      });
    before.current = on;
  }, [on]);
  return null;
}
const YESTERDAY = "yesterday";
const MONTH = "month";
/** How often the open page works its day out again. */
const REPORT_REFRESH_MS = 30_000;

/** In the thread list from midnight on, until yesterday's report has been opened on any device. */
export function MorningLine({ onNavigate }: { onNavigate: () => void }) {
  const navigate = useBbNavigate();
  const { data } = useRpcQuery({ contract: rpcContract, method: "reportWaiting", input: dayOf(Date.now(), 1) });
  if (!data?.waiting) return null;
  return (
    <button
      type="button"
      onClick={() => {
        navigate.toPluginPanel(REPORT_PAGE, { subPath: YESTERDAY });
        onNavigate();
      }}
      className={cn(
        "group/row relative mx-1 -mt-1 flex cursor-pointer items-center gap-3 overflow-hidden rounded-2xl px-3 py-2.5 text-left transition-[scale] duration-200 hover:scale-[1.02] active:scale-96 motion-reduce:transition-none [--orb:32px]",
        SPRING,
        ROW_ENTER,
      )}
    >
      <span aria-hidden className="absolute inset-0 bg-[linear-gradient(100deg,currentColor,transparent)] text-warning-text opacity-16 transition-opacity duration-200 group-hover/row:opacity-28" />
      {/* It comes up behind the edge of its disc, once. */}
      <span aria-hidden className="relative flex size-(--orb) shrink-0 items-center justify-center overflow-hidden rounded-full text-warning-text">
        <span className="absolute inset-0 bg-current opacity-16" />
        <span className="flex size-5 animate-[tl-sunrise_1100ms_cubic-bezier(0.34,1.4,0.64,1)_250ms_both] motion-reduce:animate-none">
          <Sun />
        </span>
      </span>
      <span className="relative min-w-0 flex-1">
        <span className="block truncate text-[13px] leading-5 font-medium">Yesterday's report</span>
        <span className="block truncate text-xs leading-4 text-muted-foreground">Ready to read</span>
      </span>
      <Icon name="ArrowRight" className={cn("relative size-4 shrink-0 text-muted-foreground transition-transform duration-300 group-hover/row:translate-x-1 motion-reduce:transition-none", SPRING)} aria-hidden />
    </button>
  );
}

const PAGES = [
  { subPath: "", label: "Today", title: "Today" },
  { subPath: YESTERDAY, label: "Yesterday", title: "Yesterday" },
  { subPath: MONTH, label: "30 days", title: "Last 30 days" },
] as const;

/** One of a few, with a thumb that springs to it. */
function Switch({ label, options, at, onPick, className }: { label: string; options: readonly string[]; at: number; onPick: (at: number) => void; className: string }) {
  return (
    <nav aria-label={label} style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }} className={cn("relative grid rounded-xl border border-border p-0.5 text-xs", className)}>
      <span
        aria-hidden
        style={{ transform: `translateX(${at * 100}%)`, width: `calc((100% - 4px) / ${options.length})` }}
        className="absolute inset-y-0.5 left-0.5 rounded-[10px] bg-state-active transition-transform duration-350 ease-[cubic-bezier(0.34,1.4,0.64,1)] motion-reduce:transition-none"
      />
      {options.map((option, i) => (
        <button
          key={option}
          type="button"
          aria-current={i === at ? "true" : undefined}
          onClick={() => onPick(i)}
          className={cn(
            "relative cursor-pointer rounded-lg px-1 py-2 font-medium text-muted-foreground transition-[color,scale] duration-150 ease-out hover:text-foreground active:scale-95",
            i === at && "text-foreground",
          )}
        >
          {option}
        </button>
      ))}
    </nav>
  );
}

/** How far the day is, or a whole one that is over. */
function PageFace({ at, now, day }: { at: number; now: number; day: Day }) {
  if (at === 0) return <Dial share={(now - day.from) / (day.to - day.from)} className="text-warning-text"><Sun /></Dial>;
  if (at === 1) return <Dial share={1} className="text-indigo-500"><Moon /></Dial>;
  return <Dial share={1} className="text-sky-500"><Icon name="Calendar" className="size-full" /></Dial>;
}

/** The page at /plugins/threads-manager/report, /report/yesterday and /report/month. */
export function ReportPage({ subPath }: { subPath: string }) {
  const navigate = useBbNavigate();
  const { values, isLoading } = useSettings();
  if (isLoading) return null;
  if (values?.dailyReport !== false) return <Report subPath={subPath} />;
  return (
    <Nothing title="The daily report is off" text="Turn it back on in the settings of this plugin." face={<Moon />}>
      <NothingButton onClick={() => navigate.experimental_toSettings()}>Open settings</NothingButton>
    </Nothing>
  );
}

function Report({ subPath }: { subPath: string }) {
  const navigate = useBbNavigate();
  const at = Math.max(0, PAGES.findIndex((page) => page.subPath === subPath));
  // Moves on by itself at midnight: the views refresh on a timer and tell the page.
  const [now, setNow] = useState(Date.now);
  const day = dayOf(now, at === 1 ? 1 : 0);
  const open = (i: number) => navigate.toPluginPanel(REPORT_PAGE, { subPath: PAGES[i]!.subPath, replace: true });
  const came = slide(useWay(at));
  return (
    // Pages come in from the side, and that must not add a scrollbar.
    <div className="h-full overflow-x-hidden overflow-y-auto p-4 md:p-6">
      <div className="@container mx-auto flex w-full max-w-3xl flex-col gap-5 text-sm [--ground:var(--background)]">
        <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <div key={at} style={came.style} className={cn("group/row flex items-center gap-3.5 [--orb:52px]", came.className)}>
            <PageFace at={at} now={now} day={day} />
            <div>
              <h2 className="text-2xl leading-8 font-semibold tracking-tight">{PAGES[at]!.title}</h2>
              <p className="mt-0.5 text-xs leading-4 text-muted-foreground tabular-nums">
                {subPath === MONTH ? `${SHORT_DATE.format(dayOf(now, MONTH_DAYS - 1).from)} to today` : `${DATE.format(day.from)}, midnight to ${at === 0 ? formatClock(now, now) : "midnight"}`}
              </p>
            </div>
          </div>
          <Switch label="Days" options={PAGES.map((page) => page.label)} at={at} onPick={open} className="w-72" />
        </header>
        <KnownThreads>
          {/* Keyed, so one day's numbers never stand under the other's name. */}
          <div key={subPath === MONTH ? MONTH : day.from} style={came.style} className={cn("flex flex-col gap-5", came.className)}>
            {subPath === MONTH ? (
              <MonthView now={now} refreshMs={REPORT_REFRESH_MS} onRefresh={() => setNow(Date.now())} onOpen={open} method={<Method />} />
            ) : (
              <DayView day={day} now={now} today={at === 0} onRefresh={() => setNow(Date.now())} />
            )}
          </div>
        </KnownThreads>
      </div>
    </div>
  );
}

function DayView({ day, now, today, onRefresh }: { day: Day; now: number; today: boolean; onRefresh: () => void }) {
  const query = useRpcQuery({ contract: rpcContract, method: "dayReport", input: day });
  const prs = useRpcQuery({ contract: rpcContract, method: "dayPrs", input: { from: day.from, to: day.to } });
  useRefresh(
    true,
    () => {
      if (document.hidden) return;
      onRefresh();
      void query.refetch();
      void prs.refetch();
    },
    REPORT_REFRESH_MS,
  );
  const report = query.data;
  const { mutate: opened } = useRpcMutation({ contract: rpcContract, method: "reportOpened" });
  const read = !today && report !== undefined;
  useEffect(() => {
    // Not worth a message: the line in the list just stays until the next visit.
    if (read) void opened(day).catch(() => {});
  }, [read, day.from, opened]);

  const awake = useAwakeThreads();
  const myPrs = useMyPrsAvailable(0);
  const [by, setBy] = useState<Count>("tokens");
  const split = useId();
  if (report === undefined) return query.error ? <LoadFailed what="the report" retry={query.refetch} /> : <Loading heights={[132, 108, 260]} />;

  const titles = new Map(awake.map((thread) => [thread.id, thread.displayTitle]));
  const titleOf = (line: { threadId: string; title: string }) => titles.get(line.threadId) ?? line.title;
  const unread = awake.filter((thread) => urgencyOf(thread) === 2 && thread.latestAttentionAt >= day.from && thread.latestAttentionAt < day.to);
  const empty = report.projects.length === 0 && report.failed.length + unread.length + (prs.data ? prs.data.opened.length + prs.data.merged.length : 0) === 0;
  /** A number leads to who it came from. */
  const goTo = (next: Count) => {
    setBy(next);
    document.getElementById(split)?.scrollIntoView({ block: "start", behavior: window.matchMedia(REDUCED_MOTION_QUERY).matches ? "auto" : "smooth" });
  };
  return (
    <>
      <Waiting todo={waitsOnMe(awake, prs.data?.open ?? [])} prs={prs.data ? (prs.data.unread > 0 ? "unknown" : "known") : prs.error ? "unknown" : "loading"} asking={report.asking} titleOf={titleOf} myPrs={myPrs} />
      {empty ? (
        <Nothing face={today ? <Sun /> : <Moon />} title={today ? "No agent has run yet today" : "No agent ran yesterday"} text={today ? "Start one, and its runs, time and tokens show up here." : "Nothing was started, finished or merged."} />
      ) : (
        <>
          <Numbers report={report} today={today} onPress={goTo} />
          <TheDay report={report} day={day} now={now} today={today} titleOf={titleOf} />
          <Outcomes report={report} prs={prs.data} failed={prs.error !== undefined && prs.error !== null} unread={unread} titleOf={titleOf} myPrs={myPrs} />
          {report.unanswered.length > 0 ? (
            <Section title="Closed without your answer" at={4}>
              {report.unanswered.map((line, i) => (
                <ThreadRow key={`${line.threadId}${line.at}`} glide={`${line.threadId}${line.at}`} at={i} id={line.threadId} title={titleOf(line)} look={{ ...STATUS_LOOKS["waiting-for-input"]!, label: "Closed without your answer", ring: "dots" }} text={line.text ?? ""} side={formatClock(line.at, line.at)} />
              ))}
            </Section>
          ) : null}
          <Projects id={split} report={report} titleOf={titleOf} by={by} onSort={setBy} />
          <Shares title="By model" icon="Brain" at={6} rows={report.models.map(({ id, name, runs, tokens }) => ({ name: name ?? id ?? NO_MODEL, runs, tokens: newTokens(tokens) }))} by={by} onSort={setBy}>
            {report.models.some((model) => model.runs === 0) ? NO_RUNS : null}
          </Shares>
        </>
      )}
      <Method />
    </>
  );
}

/** The threads the list's chips count: not archived, hidden or snoozed. */
function useAwakeThreads(): PluginSidebarThread[] {
  const { threads, sections } = useSidebarThreads();
  const snoozes = useSnoozes();
  const now = Date.now();
  const visible = threads.filter((t) => !t.isArchived && (!t.isHidden || isWorkflowWorker(t)));
  const { snoozed } = splitSnoozed(buildLayout(visible, sections, { now, groupBy: "date", labelOf: () => "" }), snoozes, now);
  const away = new Set(threadsIn(snoozed).map((t) => t.id));
  return visible.filter((t) => !isWorkflowWorker(t) && !away.has(t.id));
}

const TODO: Record<ToDo<unknown>["kind"], { label: string; className: string }> = {
  ask: { label: "Answer", className: "text-warning-text" },
  failed: { label: "Look into", className: "text-destructive-text" },
  fix: { label: "Fix", className: "text-destructive-text" },
  answer: { label: "Reply", className: "text-warning-text" },
  merge: { label: "Merge", className: "text-success-foreground" },
};

/** What waits on the user now, on either day: the first three as cards, the rest as rows. */
function Waiting({ todo, prs, asking, titleOf, myPrs }: { todo: ToDo<PluginSidebarThread>[]; prs: "known" | "unknown" | "loading"; asking: DayReport["asking"]; titleOf: (line: ThreadPr) => string; myPrs: boolean }) {
  const navigate = useBbNavigate();
  // The last one went while you were here: that is worth a few sparks.
  const [had, setHad] = useState(false);
  if (todo.length > 0 && !had) setHad(true);
  if (todo.length === 0 && prs !== "known") {
    // A PR GitHub says nothing about may still wait, so this is not the all-clear.
    return (
      <p {...rise(0)} className={cn("flex items-center gap-3 rounded-2xl border border-border px-4 py-3 text-[13px] leading-5 text-muted-foreground", rise(0).className)}>
        <Icon name="GitPullRequest" className="size-4.5 shrink-0" aria-hidden />
        No thread waits on you. {prs === "loading" ? "Looking up pull requests…" : "GitHub gave no answer about some pull requests."}
      </p>
    );
  }
  if (todo.length === 0) {
    return (
      <p {...rise(0)} className={cn("group/row flex items-center gap-3 rounded-2xl border border-border px-4 py-3 text-[13px] leading-5 text-muted-foreground [--orb:34px]", rise(0).className)}>
        <span className="relative flex text-success-foreground">
          {had ? <Sparks /> : null}
          <Dial share={1} className="text-success-foreground"><Icon name="Coffee" className="size-full" /></Dial>
        </span>
        {had ? "That was the last one. Nothing waits on you now." : "Nothing waits on you right now."}
      </p>
    );
  }
  const why = (one: ToDo<PluginSidebarThread>) => {
    if ("pr" in one) return one.kind === "answer" ? many(one.pr.comments?.unresolved ?? 0, "open comment") : prVerdict(one.pr).text;
    if (one.kind === "ask") return asking[one.thread.id] ?? "Waits for your answer";
    const age = formatAge(Date.now() - one.thread.latestAttentionAt);
    return `Its last run failed ${age === "now" ? "just now" : `${age} ago`}`;
  };
  const rest = todo.slice(3);
  return (
    <>
      <section aria-label="Waiting on you now">
        <h3 className="mb-2 px-1 text-[13px] leading-5 font-semibold">{todo.length > 3 ? "Do these three first" : "Do first"}</h3>
        <ol className={cn("grid gap-2.5", todo.length === 2 && "@lg:grid-cols-2", todo.length > 2 && "@lg:grid-cols-3")}>
          {todo.slice(0, 3).map((one, i) => {
            const look = TODO[one.kind];
            const content = (
              <>
                <Aura className={look.className} />
                <span className="relative flex w-full items-center justify-between [--orb:44px]">
                  {"thread" in one ? <ThreadOrb thread={one.thread} /> : <PrDisc pr={one.pr} />}
                  <Go className={look.className}>{look.label}</Go>
                </span>
                <span className="relative mt-3 line-clamp-2 text-[13px] leading-5 font-medium text-foreground">{"thread" in one ? one.thread.displayTitle : `#${one.pr.number} ${one.pr.title}`}</span>
                <span className="relative mt-1 line-clamp-3 text-xs leading-4 text-muted-foreground">{why(one)}</span>
              </>
            );
            return (
              <li key={"thread" in one ? one.thread.id : one.pr.url} style={rise(i * 2).style} className={rise(0).className}>
                {"thread" in one ? (
                  <button type="button" onClick={() => navigate.toThread(one.thread.id)} className={cn(CARD, CARD_LINK)}>
                    {content}
                  </button>
                ) : (
                  <PrLink pr={one.pr} myPrs={myPrs} onNavigate={() => {}} className={cn(CARD, CARD_LINK)}>
                    {content}
                  </PrLink>
                )}
              </li>
            );
          })}
        </ol>
      </section>
      {rest.length > 0 ? (
        <Section title="Then" at={3}>
          {rest.map((one, i) =>
            "thread" in one ? (
              <ThreadRow key={one.thread.id} glide={one.thread.id} at={i} id={one.thread.id} title={one.thread.displayTitle} look={one.kind === "ask" ? STATUS_LOOKS["waiting-for-input"]! : FAILED} text={why(one)} side={TODO[one.kind].label} />
            ) : (
              <PrRow key={one.pr.url} glide={one.pr.url} at={i} line={one} what={why(one)} myPrs={myPrs} titleOf={titleOf} />
            ),
          )}
        </Section>
      ) : null}
    </>
  );
}

type End = DayReport["ran"][number]["end"];
const ENDS: Record<End, { icon: string; colour: string; label: string }> = {
  completed: { icon: "CircleCheck", colour: "text-success-foreground", label: "completed" },
  failed: { icon: "CircleX", colour: "text-destructive-text", label: "failed" },
  stopped: { icon: "Square", colour: "text-muted-foreground", label: "stopped" },
  running: { icon: "Spinner", colour: "text-sky-500", label: "still running" },
};
// The first three categorical colours, checked for colour blindness on both grounds.
const TOKEN_PARTS = [
  { key: "input", label: "input", className: "bg-[#257de0] dark:bg-[#338ced]" },
  { key: "cacheWrite", label: "written to cache", className: "bg-[#f47230] dark:bg-[#e76624]" },
  { key: "output", label: "output", className: "bg-[#00b894] dark:bg-[#00a888]" },
] as const;

/** The day in four numbers. The first three lead to the projects they came from. */
function Numbers({ report, today, onPress }: { report: DayReport; today: boolean; onPress: (count: Count) => void }) {
  const { created, runs, tokens } = report;
  const soFar = today && report.projects.some((project) => project.threads.some((line) => line.running)) ? "so far" : null;
  return (
    <ul aria-label="The day in numbers" className={TILES}>
      <Tile at={1} look={COUNTS.runs} value={WHOLE.format(runs.completed + runs.failed + runs.stopped + runs.running)} note={runs.carried > 0 ? `and ${runs.carried} from the day before` : soFar} onPress={() => onPress("runs")} />
      <Tile at={2} look={COUNTS.ms} value={formatDuration(report.ms)} note={soFar} onPress={() => onPress("ms")} />
      <Tile at={3} look={COUNTS.tokens} value={COMPACT.format(newTokens(tokens))} title={WHOLE.format(newTokens(tokens))} note={soFar} onPress={() => onPress("tokens")} />
      <Tile at={4} look={{ icon: "SideChat", colour: "text-violet-600 dark:text-violet-500", label: "Threads created" }} value={WHOLE.format(created.total)} note={created.byAgents > 0 ? `${created.byAgents} of them by agents` : null} />
    </ul>
  );
}

/** When the agents ran, and what the new tokens were. */
function TheDay({ report, day, now, today, titleOf }: { report: DayReport; day: Day; now: number; today: boolean; titleOf: (line: { threadId: string; title: string }) => string }) {
  const { tokens } = report;
  const lines = report.projects.flatMap((project) => project.threads);
  const unknown = lines.filter((line) => line.tokens === null && !line.running && line.runs > 0).length;
  const names = new Map(lines.map((line) => [line.id, titleOf({ threadId: line.id, title: line.title })]));
  return (
    <section aria-label="How the day went" style={rise(4).style} className={cn("relative overflow-hidden rounded-2xl border border-border bg-card shadow-sm", rise(4).className)}>
      <Aura className="text-sky-500" />
      {report.ran.length > 0 ? <DayStrip ran={report.ran} day={day} now={now} today={today} nameOf={(id) => names.get(id) ?? "A thread"} /> : null}
      <div className="relative border-t border-border p-4 first:border-t-0 @xl:px-5">
        <Split title="New tokens" parts={TOKEN_PARTS.map((part) => ({ ...part, n: tokens[part.key] }))} />
        <p className="mt-2.5 text-xs leading-5 text-muted-foreground">
          {tokens.cacheRead > 0 ? (
            <span title={WHOLE.format(tokens.cacheRead)}>
              Not in that number: <span className="font-medium text-foreground tabular-nums">{COMPACT.format(tokens.cacheRead)}</span> tokens read again from cache.
            </span>
          ) : null}
          {unknown > 0 ? ` ${many(unknown, "thread")} left no token count.` : null}
        </p>
      </div>
    </section>
  );
}

const HOUR_MS = 3_600_000;
const hourOf = (time: number) => new Date(time).setMinutes(0, 0, 0);

/**
 * A capsule per run, from its start to its end; runs side by side lie over each other. Pointed at,
 * it lights up with its thread's other runs, and a press opens the thread. The strip is for the
 * pointer only: the list by project says the same in words.
 */
function DayStrip({ ran, day, now, today, nameOf }: { ran: DayReport["ran"]; day: Day; now: number; today: boolean; nameOf: (threadId: string) => string }) {
  const navigate = useBbNavigate();
  const [only, setOnly] = useState<End | null>(null);
  const [pointer, setPointer] = useState<{ time: number; run: number | null } | null>(null);
  // Only the hours with something in them.
  const from = hourOf(ran[0]!.from);
  const to = Math.min(day.to, hourOf(Math.max(today ? now : 0, ...ran.map((run) => run.to)) - 1) + HOUR_MS);
  const placeOf = (time: number) => ((time - from) / (to - from)) * 100;
  const lanes = lanesOf(ran, (to - from) * 0.014);
  const count = Math.max(...lanes) + 1;
  const [height, pitch] = count <= 4 ? [17, 23] : count <= 8 ? [11, 15] : [6, 8];
  const hours = Math.round((to - from) / HOUR_MS);
  const step = hours <= 8 ? 1 : hours <= 16 ? 2 : 4;
  const ticks = Array.from({ length: Math.ceil(hours / step) }, (_, i) => from + i * step * HOUR_MS);
  const at = (time: number) => ran.filter((run) => run.from <= time && run.to > time).length;
  const peak = Math.max(...ran.map((run) => at(run.from)));
  const pointed = pointer?.run == null ? undefined : ran[pointer.run];
  const ends = (Object.keys(ENDS) as End[]).map((end) => ({ end, n: ran.filter((run) => run.end === end).length })).filter(({ n }) => n > 0);
  const labelOf = (end: End) => (end === "running" && !today ? "ran past midnight" : ENDS[end].label);
  const runUnder = (event: PointerEvent | React.MouseEvent) => {
    const id = (event.target as Element).closest("[data-run]")?.getAttribute("data-run");
    return id == null ? null : Number(id);
  };
  return (
    <div className="relative flex flex-col gap-3 p-4 @xl:p-5">
      <div aria-hidden>
        <p className="flex h-5 items-center gap-2 text-[13px] leading-5">
          {pointed ? (
            <>
              <span className={cn("size-2.5 shrink-0 rounded-full bg-current", ENDS[pointed.end].colour)} />
              <span className="truncate font-medium">{nameOf(pointed.threadId)}</span>
              <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
                {formatClock(pointed.from, pointed.from)} to {pointed.to === day.to ? "midnight" : pointed.end === "running" ? "now" : formatClock(pointed.to, pointed.to)}, {labelOf(pointed.end)}
              </span>
            </>
          ) : pointer ? (
            <>
              <span className="font-medium tabular-nums">{formatClock(pointer.time, pointer.time)}</span>
              <span className="text-xs text-muted-foreground">{today && pointer.time > now ? "still to come" : at(pointer.time) === 0 ? "no agent was running" : `${many(at(pointer.time), "agent")} running`}</span>
            </>
          ) : (
            <span className="truncate text-xs text-muted-foreground">A capsule per run.{peak > 1 ? ` At most ${peak} ran at once.` : ""}</span>
          )}
        </p>
        <div
          onPointerMove={(event) => {
            const { left, width } = event.currentTarget.getBoundingClientRect();
            setPointer({ time: from + Math.min(1, Math.max(0, (event.clientX - left) / width)) * (to - from), run: runUnder(event) });
          }}
          onPointerLeave={() => setPointer(null)}
          onClick={(event) => {
            const run = runUnder(event);
            if (run !== null) navigate.toThread(ran[run]!.threadId);
          }}
          style={{ height: Math.max(count, 2) * pitch + 14 }}
          className="relative mt-2 border-b border-border"
        >
          {ticks.map((time) => (
            <span key={time} style={{ left: `${placeOf(time)}%` }} className="absolute inset-y-0 w-px bg-border/60" />
          ))}
          {today ? (
            <span style={{ left: `${placeOf(now)}%` }} className="absolute inset-y-0 w-px bg-sky-500/70 transition-[left] duration-700 motion-reduce:transition-none">
              <span className="absolute -top-1 -left-[3px] size-[7px] rounded-full bg-sky-500" />
            </span>
          ) : null}
          {pointer && !pointed ? <span style={{ left: `${placeOf(pointer.time)}%` }} className="pointer-events-none absolute inset-y-0 w-px bg-foreground/40" /> : null}
          {ran.map((run, i) => {
            const own = pointed?.threadId === run.threadId;
            return (
              <span
                key={`${run.threadId}${run.from}`}
                data-run={i}
                style={{ left: `${placeOf(run.from)}%`, width: `max(${placeOf(run.to) - placeOf(run.from)}%, 6px)`, height, bottom: 7 + lanes[i]! * pitch }}
                className={cn(
                  "absolute cursor-pointer transition-[scale,opacity,width] duration-250 before:absolute before:-inset-x-0.5 before:-inset-y-[3px] motion-reduce:transition-none",
                  SPRING,
                  ENDS[run.end].colour,
                  only !== null && run.end !== only ? "opacity-12" : pointed && !own && "opacity-30",
                  pointer?.run === i && "scale-y-130",
                )}
              >
                <span
                  style={{ animationDelay: `${Math.min(i * 22, 700)}ms` }}
                  className={cn(
                    "block size-full origin-left rounded-full bg-current animate-[tl-fill_620ms_cubic-bezier(0.34,1.4,0.64,1)_both] motion-reduce:animate-none",
                    run.from === day.from && "rounded-l-none",
                    run.to === day.to && "rounded-r-none",
                  )}
                >
                  {run.end === "running" && today ? <span className="block size-full rounded-full bg-card/45 animate-pulse motion-reduce:hidden" /> : null}
                </span>
              </span>
            );
          })}
        </div>
        <div className="relative h-5 text-[11px] leading-4 text-muted-foreground tabular-nums">
          {ticks.map((time, i) => (
            <span key={time} style={{ left: `${placeOf(time)}%` }} className={cn("absolute top-1", i > 0 && "-translate-x-1/2")}>{formatClock(time, time)}</span>
          ))}
        </div>
      </div>
      <div role="group" aria-label="How runs ended" className="flex flex-wrap gap-1.5">
        {ends.map(({ end, n }) => (
          <Chip key={end} look={ENDS[end]} on={only === end} n={n} label={labelOf(end)} onClick={() => setOnly(only === end ? null : end)} />
        ))}
      </div>
    </div>
  );
}

/** Parts of a whole as one bar, each named with its number under it. A part and its name light up together. */
function Split({ title, parts }: { title: string; parts: { label: string; n: number; className: string }[] }) {
  const [over, setOver] = useState<string | null>(null);
  const shown = parts.filter((part) => part.n > 0);
  const total = shown.reduce((sum, part) => sum + part.n, 0);
  if (shown.length === 0) return null;
  const point = (label: string) => ({ onPointerEnter: () => setOver(label), onPointerLeave: () => setOver(null) });
  return (
    <div>
      <h4 className="text-xs leading-4 text-muted-foreground">{title}</h4>
      <div aria-hidden className="mt-1 flex h-7 origin-left items-center gap-0.5 animate-[tl-fill_700ms_cubic-bezier(0.22,1,0.36,1)_300ms_both] motion-reduce:animate-none">
        {shown.map((part) => (
          <span key={part.label} {...point(part.label)} style={{ flexGrow: part.n }} className="flex h-full min-w-1.5 basis-0 items-center transition-[flex-grow] duration-500 motion-reduce:transition-none">
            <span className={cn("h-3 w-full rounded-full transition-[scale,opacity] duration-250 motion-reduce:transition-none", SPRING, part.className, over === part.label ? "scale-y-175" : over !== null && "opacity-40")} />
          </span>
        ))}
      </div>
      <ul className="-mx-2 mt-1 flex flex-wrap gap-1 text-xs leading-4">
        {shown.map((part) => (
          <li key={part.label} {...point(part.label)} title={WHOLE.format(part.n)} className={cn("flex items-center gap-1.5 rounded-full px-2 py-1 transition-[background-color,opacity] duration-200", over === part.label ? "bg-state-hover" : over !== null && "opacity-50")}>
            <span className={cn("size-2 rounded-full transition-[scale] duration-250 motion-reduce:transition-none", SPRING, part.className, over === part.label && "scale-150")} aria-hidden />
            <span className="font-medium tabular-nums">{COMPACT.format(part.n)}</span>
            <span className="text-muted-foreground">{part.label}</span>
            <span className="text-muted-foreground tabular-nums">{part.n / total < 0.005 ? "<1%" : PERCENT.format(part.n / total)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const OUTCOMES = {
  merged: { icon: "GitMerge", colour: "text-pr-merged", label: "merged" },
  opened: { icon: "GitPullRequestArrow", colour: "text-success-foreground", label: "opened" },
  failed: { icon: "CircleX", colour: "text-destructive-text", label: "failed" },
  unread: { icon: "MailOpen", colour: "text-sky-500", label: "to read" },
} as const;
type Outcome = keyof typeof OUTCOMES;

/** Pull requests, failed runs and what is left to read, with a chip for each kind. */
function Outcomes({ report, prs, failed: noPrs, unread, titleOf, myPrs }: { report: DayReport; prs: { opened: ThreadPr[]; merged: ThreadPr[]; unread: number } | undefined; failed: boolean; unread: PluginSidebarThread[]; titleOf: (line: { threadId: string; title: string }) => string; myPrs: boolean }) {
  const [only, setOnly] = useState<Outcome | null>(null);
  const { opened = [], merged = [] } = prs ?? {};
  const prRow = (kind: Outcome, what: string) => (line: ThreadPr) => ({ kind, key: `${kind} ${line.pr.url}`, row: (key: string, at: number) => <PrRow key={key} glide={key} at={at} line={line} what={what} myPrs={myPrs} titleOf={titleOf} /> });
  const rows: { kind: Outcome; key: string; row: (key: string, at: number) => ReactNode }[] = [
    ...merged.map(prRow("merged", "Merged")),
    ...opened.filter(({ pr }) => !merged.some((one) => one.pr.url === pr.url)).map(prRow("opened", "Opened")),
    ...report.failed.map((line) => ({
      kind: "failed" as const,
      key: `failed ${line.threadId} ${line.at}`,
      row: (key: string, at: number) => <ThreadRow key={key} glide={key} at={at} id={line.threadId} title={titleOf(line)} look={FAILED} text={line.text ?? "This run failed"} side={formatClock(line.at, line.at)} />,
    })),
    ...unread.map((thread) => ({
      kind: "unread" as const,
      key: `unread ${thread.id}`,
      row: (key: string, at: number) => <ThreadRow key={key} glide={key} at={at} id={thread.id} title={thread.displayTitle} look={STATUS_LOOKS["unread-success"]!} text="Finished, not read yet" side={formatClock(thread.latestAttentionAt, thread.latestAttentionAt)} />,
    })),
  ];
  const kinds = (Object.keys(OUTCOMES) as Outcome[]).map((kind) => ({ kind, n: rows.filter((row) => row.kind === kind).length })).filter(({ n }) => n > 0);
  // The kind can run out while it is picked: the last one gets read.
  const go = kinds.some(({ kind }) => kind === only) ? only : null;
  return (
    <Section
      title="What came of it"
      at={5}
      action={
        kinds.length > 1 ? (
          <div role="group" aria-label="Show only" className="flex flex-wrap gap-1.5">
            {kinds.map(({ kind, n }) => (
              <Chip key={kind} look={OUTCOMES[kind]} on={go === kind} n={n} label={OUTCOMES[kind].label} onClick={() => setOnly(go === kind ? null : kind)} />
            ))}
          </div>
        ) : null
      }
    >
      {rows.filter(({ kind }) => go === null || kind === go).map(({ key, row }, i) => row(key, i))}
      {prs === undefined ? (
        <Quiet>{noPrs ? "Couldn't look up pull requests." : "Looking up pull requests…"}</Quiet>
      ) : (
        <>
          {rows.length === 0 ? <Quiet>No PR opened or merged, no failed run, nothing left to read.</Quiet> : null}
          {prs.unread > 0 ? <Quiet>GitHub gave no answer for {many(prs.unread, "PR")}. Check your gh login.</Quiet> : null}
        </>
      )}
    </Section>
  );
}

/** Each project opens into its threads. */
function Projects({ id, report: { projects }, titleOf, by, onSort }: { id: string; report: DayReport; titleOf: (line: { threadId: string; title: string }) => string; by: Count; onSort: (by: Count) => void }) {
  const [open, setOpen] = useState<readonly string[]>(projects.slice(0, 1).map((project) => project.name));
  if (projects.length === 0) return null;
  const numberOf = (row: { runs: number; ms: number; tokens: DayReport["tokens"] | null }) => (by === "tokens" ? (row.tokens ? newTokens(row.tokens) : 0) : row[by]);
  const most = <T extends Parameters<typeof numberOf>[0]>(rows: readonly T[]) => [...rows].sort((a, b) => numberOf(b) - numberOf(a));
  const sorted = most(projects);
  return (
    <Section id={id} title="By project" at={5}>
      <FactHeads by={by} onSort={onSort} />
      {sorted.flatMap((project, i) => {
        const isOpen = open.includes(project.name);
        return [
          <button
            key={project.name}
            type="button"
            aria-expanded={isOpen}
            data-glide={`project ${project.name}`}
            data-glow=""
            onClick={() => setOpen(isOpen ? open.filter((name) => name !== project.name) : [...open, project.name])}
            style={{ ["--stagger" as string]: staggerOf(i) }}
            className={cn(ROW, ROW_ENTER)}
          >
            <span data-orb="" className={cn("relative flex size-7 shrink-0 items-center justify-center rounded-full transition-[scale] duration-200 ease-out", COUNTS[by].colour)}>
              <span aria-hidden className="absolute inset-0 rounded-full bg-current opacity-12" />
              <Icon name="ChevronRight" aria-hidden className={cn("relative size-3.5 transition-[rotate] duration-300 motion-reduce:transition-none", SPRING, isOpen && "rotate-90")} />
            </span>
            <span className="min-w-0 flex-1 truncate text-[13px] leading-5 font-medium @xl:w-44 @xl:flex-none" title={project.name}>{project.name}</span>
            <Meter share={numberOf(project) / Math.max(1, numberOf(sorted[0]!))} by={by} />
            <Facts by={by} runs={project.runs} time={formatDuration(project.ms)} tokens={COMPACT.format(newTokens(project.tokens))} exact={WHOLE.format(newTokens(project.tokens))} />
          </button>,
          ...(isOpen
            ? most(project.threads).map((thread, at) => (
                <ThreadFacts key={thread.id} at={at} by={by} id={thread.id} title={titleOf({ threadId: thread.id, title: thread.title })} runs={thread.runs} failed={thread.failed} ms={thread.ms} tokens={thread.tokens && newTokens(thread.tokens)} running={thread.running} className="pl-6 @xl:pl-10" />
              ))
            : []),
        ];
      })}
    </Section>
  );
}

function Method() {
  return (
    <details className="group/method px-1 text-xs leading-5 text-muted-foreground">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 hover:text-foreground [&::-webkit-details-marker]:hidden">
        <Icon name="ChevronRight" className="size-3 transition-transform duration-200 group-open/method:rotate-90 motion-reduce:transition-none" aria-hidden />
        How this is counted
      </summary>
      <ul className="mt-1.5 flex max-w-prose list-disc flex-col gap-1 pl-5">
        <li>A day runs from midnight to midnight, your time. A run counts on the day it began. Its time and tokens are split at midnight.</li>
        <li>Archived and hidden threads count, and so do threads that agents started. A deleted thread is gone from bb, so it is gone from here too.</li>
        <li>Time adds up over agents that ran side by side. The time a run waited for your answer is left out, and so is any stretch of over an hour in which the model sent nothing, such as a closed laptop. One command that runs that long is left out too.</li>
        <li>A capsule in the strip covers a run from its start to its end, with the waits and the silent hours that its time leaves out.</li>
        <li>New tokens are input, cache writes and output. For Claude Code they come from its own transcripts on this machine, message by message, subagents included.</li>
        <li>Other agents, and threads on other machines, are counted by the running total bb keeps. bb keeps only the newest one, so an older thread can be unknown.</li>
        <li>Today and yesterday are worked out each time you open them. For the 30 days, the server keeps one small record per finished day: numbers, and the names of projects and models. No titles, prompts or replies. Each is deleted after 30 days.</li>
        <li>Week on week compares the last 7 full days with the 7 before them. Today is left out.</li>
        <li>Days from before you had this page are filled in from what bb still has, so threads you deleted by then are missing from them.</li>
      </ul>
    </details>
  );
}
