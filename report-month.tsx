// The report's last 30 days: a bar per day for the number you pick, one project's part in them, the
// small report of the day you pick, and what to change.
import { useId, useRef, useState, type PointerEvent } from "react";
import { experimental_useRpcQuery as useRpcQuery, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { MONTH_DAYS, rpcContract, type DayRecord, type ThreadPr } from "./contract";
import { Aura, rise } from "./hover-card";
import { SPRING } from "./motion";
import { addUp, formatDuration, hintsOf, lastDays, newTokens, weekOnWeek, type Day, type Hint } from "./organize";
import { PrLink, useMyPrsAvailable } from "./pull-requests";
import {
  CARD,
  CARD_LINK,
  COMPACT,
  COUNTS,
  DATE,
  Dial,
  FactHeads,
  Go,
  many,
  NO_MODEL,
  NO_RUNS,
  PERCENT,
  PrRow,
  Quiet,
  Roll,
  ROW,
  Section,
  Shares,
  SHORT_DATE,
  slide,
  ThreadFacts,
  Tile,
  TILES,
  useWay,
  WHOLE,
  type Count,
} from "./report-parts";
import { Chip } from "./subagent-steps";
import { LoadFailed, Loading, Nothing, useRefresh } from "./subagent-tab";
import { REDUCED_MOTION_QUERY } from "@/components/ui/hooks/use-media-query";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

/** What the bars can show. */
type Metric = Count | "merged";
const METRICS = { ...COUNTS, merged: { icon: "GitMerge", colour: "text-pr-merged", label: "PRs merged", short: WHOLE.format, text: (n: number) => `${many(n, "PR")} merged` } };
const numberOf = (day: DayRecord, count: Count) => (count === "tokens" ? newTokens(day.tokens) : day[count]);
const MAX_PROJECTS = 6;

export function MonthView({ now, refreshMs, onRefresh, onOpen, method }: { now: number; refreshMs: number; onRefresh: () => void; onOpen: (page: number) => void; method: React.ReactNode }) {
  const days = lastDays(now, MONTH_DAYS);
  const query = useRpcQuery({ contract: rpcContract, method: "month", input: { days } });
  const prs = useRpcQuery({ contract: rpcContract, method: "dayPrs", input: { from: days[0]!.from, to: days.at(-1)!.to } });
  useRefresh(
    true,
    () => {
      if (document.hidden) return;
      onRefresh();
      void query.refetch();
      void prs.refetch();
    },
    refreshMs,
  );
  const myPrs = useMyPrsAvailable(0);
  const [picked, setPicked] = useState<string | null>(null);
  const [metric, setMetric] = useState<Metric>("tokens");
  const [project, setProject] = useState<string | null>(null);
  const chart = useRef<HTMLElement>(null);
  const records = query.data?.days ?? [];
  // The newest finished day with something in it, until another is picked.
  const at = Math.max(0, picked === null ? records.map((record) => record.runs > 0).lastIndexOf(true, records.length - 2) : records.findIndex((record) => record.date === picked));
  const way = useWay(at);
  if (query.data === undefined) {
    if (query.error) return <LoadFailed what="the last 30 days" retry={query.refetch} />;
    return (
      <>
        <p className="px-1 text-xs leading-5 text-muted-foreground">Adding up the last 30 days. The first time takes a few seconds.</p>
        <Loading heights={[108, 300, 180]} />
      </>
    );
  }
  if (records.every((record) => record.runs === 0)) {
    return (
      <>
        <Nothing face={<Icon name="Calendar" className="size-full" />} title="No agent ran in the last 30 days" text="Every day with a run gets a bar here." />
        {method}
      </>
    );
  }
  const { titles } = query.data;
  const on = (day: Day) => (time: number | undefined) => time !== undefined && time >= day.from && time < day.to;
  const merged = days.map((day) => (prs.data?.merged ?? []).filter(({ pr }) => on(day)(pr.mergedAt)));
  const opened = days.map((day) => (prs.data?.opened ?? []).filter(({ pr }) => on(day)(pr.openedAt)));
  const valuesOf = (one: Metric) => (one === "merged" ? merged.map((lines) => lines.length) : records.map((record) => numberOf(record, one)));
  const projects = addUp(records.flatMap((day) => day.projects), (row) => row.name).map(({ key, ...sum }) => ({ ...sum, name: key! }));
  const models = addUp(records.flatMap((day) => day.models), (row) => row.name).map(({ key, runs, tokens }) => ({ name: key ?? NO_MODEL, runs, tokens }));
  // Projects and models have no PRs of their own: they keep to the tokens.
  const count: Count = metric === "merged" ? "tokens" : metric;
  const change = (values: number[]) => {
    const by = weekOnWeek(values);
    if (by === null) return null;
    if (Math.abs(by) < 0.005) return "same as the week before";
    return by >= 1 ? `↑ ${COMPACT.format(by + 1)}× the week before` : `${by > 0 ? "↑" : "↓"} ${PERCENT.format(Math.abs(by))} week on week`;
  };
  const show = (next: Metric) => {
    setMetric(next);
    if (next === "merged") setProject(null);
  };
  /** From a hint: the bars it is about, and the day where it shows most. */
  const showWorst = (next: Metric, of: (day: DayRecord) => number) => {
    show(next);
    setProject(null);
    setPicked(records.reduce((worst, record) => (of(record) > of(worst) ? record : worst)).date);
    chart.current?.scrollIntoView({ block: "start", behavior: window.matchMedia(REDUCED_MOTION_QUERY).matches ? "auto" : "smooth" });
  };
  const partOf = (record: DayRecord) => record.projects.find((row) => row.name === project);
  return (
    <>
      <ul aria-label="The month in numbers. Press one to see it by day." title="Week on week: the last 7 full days against the 7 before" className={TILES}>
        {(["runs", "ms", "tokens"] as const).map((one, i) => {
          const values = valuesOf(one);
          const total = values.reduce((sum, n) => sum + n, 0);
          return <Tile key={one} at={i} look={COUNTS[one]} value={COUNTS[one].short(total)} title={WHOLE.format(total)} note={change(values)} on={metric === one} onPress={() => show(one)} />;
        })}
        <Tile
          at={3}
          look={METRICS.merged}
          value={prs.data ? WHOLE.format(prs.data.merged.length) : prs.error ? "?" : "…"}
          note={prs.data ? (prs.data.unread > 0 ? `no answer for ${many(prs.data.unread, "PR")}` : change(valuesOf("merged"))) : prs.error ? "GitHub gave no answer" : "asking GitHub"}
          on={metric === "merged"}
          disabled={prs.data === undefined}
          onPress={() => show("merged")}
        />
      </ul>
      <section ref={chart} aria-label={`${METRICS[metric].label} by day`} style={rise(3).style} className={cn("relative scroll-mt-4 overflow-hidden rounded-2xl border border-border bg-card p-4 shadow-sm @xl:p-5", rise(3).className)}>
        <Aura key={metric} className={cn(METRICS[metric].colour, "animate-in fade-in duration-500")} />
        <DayBars
          days={days}
          records={records}
          metric={metric}
          values={valuesOf(metric)}
          parts={project === null ? null : records.map((record) => partOf(record)?.[count] ?? 0)}
          failed={metric === "runs" ? records.map((record) => (project === null ? record : partOf(record))?.failed ?? 0) : null}
          project={project}
          at={at}
          onPick={(i) => setPicked(records[i]!.date)}
        />
        {projects.length > 1 ? (
          <div role="group" aria-label="Show one project's part" className={cn("relative mt-4 flex flex-wrap gap-1.5", metric === "merged" && "invisible")}>
            {projects.slice(0, MAX_PROJECTS).map((row) => (
              <Chip key={row.name} look={{ icon: "Folder", colour: COUNTS[count].colour }} on={project === row.name} n={COUNTS[count].short(row[count])} label={row.name} onClick={() => setProject(project === row.name ? null : row.name)} />
            ))}
          </div>
        ) : null}
      </section>
      <DayCard way={way} by={count} onSort={show} day={days[at]!} record={records[at]!} titles={titles} opened={opened[at]!} merged={merged[at]!} myPrs={myPrs} onOpen={at >= records.length - 2 ? () => onOpen(records.length - 1 - at) : null} />
      <Hints hints={hintsOf(records, prs.data?.open ?? [], now)} titles={titles} myPrs={myPrs} onWorst={showWorst} />
      <Shares title="By project" icon="Folder" at={3} rows={projects} by={count} onSort={show} />
      <Shares title="By model" icon="Brain" at={4} rows={models} by={count} onSort={show}>
        {models.some((model) => model.runs === 0) ? NO_RUNS : null}
      </Shares>
      {method}
    </>
  );
}

/** The pointed bar stretches, and the ones next to it a little. */
const SWELL = ["1.3 1.05", "1.12 1.02"];

/**
 * A bar per day, in a bubble what it stands for. They are radio buttons, so the arrow keys walk
 * through them; a pressed pointer picks every day it passes. `parts`: one project's share of each.
 */
function DayBars({ days, records, metric, values, parts, failed, project, at, onPick }: { days: Day[]; records: DayRecord[]; metric: Metric; values: number[]; parts: number[] | null; failed: number[] | null; project: string | null; at: number; onPick: (at: number) => void }) {
  const [over, setOver] = useState<number | null>(null);
  const name = useId();
  const { colour, short, text } = METRICS[metric];
  const most = Math.max(1, ...values);
  const today = records.length - 1;
  const shown = Math.min(over ?? at, today);
  const heightOf = (i: number) => (values[i]! / most) * 100;
  const middle = ((shown + 0.5) / values.length) * 100;
  const unknown = new Set(records.flatMap((record, i) => record.threads.flatMap((thread) => (i < today && thread.tokens === null && thread.runs > 0 ? thread.id : [])))).size;
  const sayOf = (i: number) => `${text((parts ?? values)[i]!)}${failed && failed[i]! > 0 ? `, ${failed[i]} failed` : ""}${i === today ? " so far" : ""}`;
  const dayUnder = (event: PointerEvent<HTMLElement>) => {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    return Math.min(today, Math.max(0, Math.floor(((event.clientX - left) / width) * values.length)));
  };
  const travels = cn("transition-transform duration-350 motion-reduce:transition-none", SPRING);
  return (
    <div className="@container relative">
      <div aria-hidden className="relative h-16">
        <div style={{ transform: `translateX(clamp(0px, ${middle}cqw - 50%, 100cqw - 100%))` }} className={cn("absolute top-0 left-0 z-10 w-max max-w-full rounded-xl border border-border bg-popover px-3 py-1.5 shadow-sm", travels)}>
          <p className="text-[15px] leading-5 font-semibold tracking-tight tabular-nums">
            <Roll text={sayOf(shown)} />
          </p>
          <p className="truncate text-xs leading-4 text-muted-foreground">{DATE.format(days[shown]!.from)}{project === null ? "" : `, ${project}`}</p>
        </div>
      </div>
      <div className="relative h-40 border-b border-border">
        <p aria-hidden className="absolute inset-x-0 bottom-full border-b border-dashed border-border pb-0.5 text-[11px] leading-4 text-muted-foreground tabular-nums">{short(most)}</p>
        {/* Marks the picked day, and springs to the next one. */}
        <span aria-hidden style={{ width: `${100 / values.length}%`, transform: `translateX(${at * 100}%)` }} className={cn("absolute inset-y-0 left-0 bg-linear-to-t from-state-active to-transparent", travels)} />
        <span aria-hidden style={{ transform: `translateX(${middle}cqw)`, height: `calc(14px + ${100 - heightOf(shown)}%)` }} className={cn("absolute -top-3.5 left-0 border-l border-foreground/35", travels)} />
        <fieldset
          onPointerMove={(event) => {
            const i = dayUnder(event);
            setOver(i);
            if (event.buttons === 1 && i !== at) onPick(i);
          }}
          onPointerLeave={() => setOver(null)}
          className={cn("absolute inset-0 flex touch-pan-y select-none", colour)}
        >
          <legend className="sr-only">Pick a day</legend>
          {records.map((record, i) => {
            const part = values[i]! > 0 ? ((parts ?? values)[i]! / values[i]!) * 100 : 0;
            const red = failed && values[i]! > 0 ? Math.min(part, (failed[i]! / values[i]!) * 100) : 0;
            return (
              <label key={record.date} className="relative flex h-full min-w-0 flex-1 cursor-pointer items-end justify-center px-px @xl:px-0.5">
                <input type="radio" name={name} checked={i === at} onChange={() => onPick(i)} aria-label={`${DATE.format(days[i]!.from)}: ${sayOf(i)}`} className="peer absolute inset-0 cursor-pointer opacity-0" />
                {/* Its own box: the bar inside is delayed by its place, and the pointer must not wait for that. */}
                <span
                  aria-hidden
                  style={{ scale: over === null ? undefined : SWELL[Math.abs(i - over)] }}
                  className={cn(
                    "pointer-events-none flex h-full w-full max-w-5 origin-bottom items-end rounded-t-[4px] transition-[scale,opacity] duration-250 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring motion-reduce:scale-100! motion-reduce:transition-none",
                    SPRING,
                    over !== null && over !== i && "opacity-55",
                  )}
                >
                  <span
                    style={{ height: `${heightOf(i)}%`, transitionDelay: `${i * 9}ms`, animationDelay: `${i * 14}ms` }}
                    className={cn(
                      "relative w-full origin-bottom animate-[tl-grow_500ms_cubic-bezier(0.34,1.4,0.64,1)_both] overflow-hidden rounded-t-[4px] transition-[height] duration-500 motion-reduce:animate-none motion-reduce:transition-none",
                      values[i] === 0 ? "min-h-0.5 bg-border" : "min-h-1",
                      i === today && "opacity-60",
                      SPRING,
                    )}
                  >
                    {values[i]! > 0 ? (
                      <>
                        <span className={cn("absolute inset-0 bg-current transition-opacity duration-300", parts ? "opacity-22" : "opacity-0")} />
                        <span style={{ height: `${part}%` }} className="absolute inset-x-0 bottom-0 bg-current transition-[height] duration-450 ease-out motion-reduce:transition-none" />
                        {red > 0 ? <span style={{ height: `${red}%`, bottom: `${part - red}%` }} className="absolute inset-x-0 min-h-1.5 border-b-2 border-card bg-destructive-text" /> : null}
                      </>
                    ) : null}
                  </span>
                </span>
              </label>
            );
          })}
        </fieldset>
      </div>
      <div aria-hidden className="flex h-5 text-[11px] leading-4 text-muted-foreground">
        {days.map((day, i) => (
          <span key={day.date} className="relative min-w-0 flex-1">
            {(today - i) % 7 === 0 ? <span className={cn("absolute top-1 whitespace-nowrap", i === today ? "right-0" : "left-1/2 -translate-x-1/2")}>{i === today ? "Today" : SHORT_DATE.format(day.from)}</span> : null}
          </span>
        ))}
      </div>
      {metric === "tokens" && unknown > 0 ? <p className="mt-2 text-xs leading-5 text-muted-foreground">{many(unknown, "thread")} left no token count, so some days are higher than they look.</p> : null}
      {failed?.some((n) => n > 0) ? (
        <p className="mt-2 flex items-center gap-1.5 text-xs leading-5 text-muted-foreground">
          <span aria-hidden className="size-2 rounded-full bg-destructive-text" />
          The red part failed.
        </p>
      ) : null}
    </div>
  );
}

/** The small report of one day. It comes in from the side you went to. `onOpen` leads to its full one, which only today and yesterday have. */
function DayCard({ way, by, onSort, day, record, titles, opened, merged, myPrs, onOpen }: { way: number; by: Count; onSort: (by: Count) => void; day: Day; record: DayRecord; titles: Record<string, string>; opened: ThreadPr[]; merged: ThreadPr[]; myPrs: boolean; onOpen: (() => void) | null }) {
  const titleOf = (line: ThreadPr) => line.title;
  const facts = [
    ...(["runs", "ms", "tokens"] as const).map((count) => ({ icon: COUNTS[count].icon, colour: COUNTS[count].colour, text: COUNTS[count].text(numberOf(record, count)) })),
    record.failed > 0 ? { icon: "CircleX", colour: "text-destructive-text", text: `${record.failed} failed` } : null,
    record.created > 0 ? { icon: "SideChat", colour: "text-violet-600 dark:text-violet-500", text: `${many(record.created, "thread")} created` } : null,
    record.resumed.times > 0 ? { icon: "Repeat", colour: "text-warning-text", text: `${COMPACT.format(record.resumed.tokens)} tokens to pick threads up again` } : null,
    record.waitedMs >= 60_000 ? { icon: "Coffee", colour: "text-warning-text", text: `${formatDuration(record.waitedMs)} waiting for you` } : null,
    record.unanswered > 0 ? { icon: "CircleQuestion", colour: "text-warning-text", text: `${many(record.unanswered, "question")} closed without your answer` } : null,
  ].filter((fact) => fact !== null);
  const threads = [...record.threads].sort((a, b) => (b[by] ?? 0) - (a[by] ?? 0));
  const came = slide(way);
  return (
    <Section title={<span key={record.date} style={came.style} className={cn("inline-block", came.className)}>{DATE.format(day.from)}</span>} at={4}>
      <div key={record.date} style={came.style} className={cn("relative flex flex-col", came.className)}>
        {threads.length + opened.length + merged.length === 0 ? (
          <Quiet>No agent ran this day.</Quiet>
        ) : (
          <>
            <ul className="flex flex-wrap gap-x-4 gap-y-1.5 px-2.5 pt-2 pb-2.5 text-xs leading-4 tabular-nums">
              {facts.map(({ icon, colour, text }) => (
                <li key={icon} className="flex items-center gap-1.5">
                  <Icon name={icon} aria-hidden className={cn("size-3.5 shrink-0", colour)} />
                  {text}
                </li>
              ))}
            </ul>
            {threads.length > 0 ? <FactHeads by={by} onSort={onSort} /> : null}
            {threads.map((thread, i) => <ThreadFacts key={thread.id} at={i} by={by} {...thread} title={titles[thread.id] ?? null} />)}
            {merged.map((line, i) => <PrRow key={`merged ${line.pr.url}`} glide={`merged ${line.pr.url}`} at={i} line={line} what="Merged" myPrs={myPrs} titleOf={titleOf} />)}
            {opened.filter(({ pr }) => !merged.some((one) => one.pr.url === pr.url)).map((line, i) => <PrRow key={`opened ${line.pr.url}`} glide={`opened ${line.pr.url}`} at={i} line={line} what="Opened" myPrs={myPrs} titleOf={titleOf} />)}
          </>
        )}
        {onOpen ? (
          <button type="button" data-glow="" onClick={onOpen} className={cn(ROW, "gap-2 text-xs leading-5 font-medium")}>
            Open its full report
            <Icon name="ArrowRight" className={cn("size-3.5 transition-transform duration-300 group-hover/row:translate-x-1 motion-reduce:transition-none", SPRING)} aria-hidden />
          </button>
        ) : null}
      </div>
    </Section>
  );
}

/** What to change, worked out by the rules in hintsOf. Each leads to where it shows. */
function Hints({ hints, titles, myPrs, onWorst }: { hints: Hint[]; titles: Record<string, string>; myPrs: boolean; onWorst: (metric: Metric, of: (day: DayRecord) => number) => void }) {
  const navigate = useBbNavigate();
  const lookOf = (hint: Hint): { className: string; icon: string; share: number; value: string; title: string; text: string; go: string; onPress?: () => void } => {
    switch (hint.kind) {
      case "failed":
        return { className: "text-destructive-text", icon: "CircleX", share: hint.failed / hint.runs, value: WHOLE.format(hint.failed), title: "runs failed", text: `That is ${PERCENT.format(hint.failed / hint.runs)} of all runs.${hint.project ? ` Most of them were in ${hint.project}.` : ""}`, go: "Show the worst day", onPress: () => onWorst("runs", (day) => day.failed) };
      case "resumed":
        return { className: "text-warning-text", icon: "Repeat", share: hint.share, value: PERCENT.format(hint.share), title: "of new tokens went to picking threads up again", text: `${hint.times} times a thread went on after more than an hour. Its cache was gone by then, so its history was written there again: ${COMPACT.format(hint.tokens)} tokens. A new task costs less in a new thread.`, go: "Show the worst day", onPress: () => onWorst("tokens", (day) => day.resumed.tokens) };
      case "waited":
        return { className: "text-warning-text", icon: "Coffee", share: hint.share, value: formatDuration(hint.ms), title: "spent waiting for you", text: `Runs stood still until you answered.${hint.unanswered > 0 ? ` ${many(hint.unanswered, "question")} closed without an answer.` : ""} The shortcut Mod+Alt+J opens the next thread that needs you.`, go: "Show the worst day", onPress: () => onWorst("ms", (day) => day.waitedMs) };
      case "thread":
        return { className: "text-sky-500", icon: "MessageSquare", share: hint.share, value: PERCENT.format(hint.share), title: "of new tokens went to one thread", text: `${titles[hint.id] ?? "A deleted thread"}: ${COMPACT.format(hint.tokens)} on ${many(hint.days, "day")}. Splitting a job this big keeps each thread's history short.`, go: "Open it", onPress: titles[hint.id] ? () => navigate.toThread(hint.id) : undefined };
      case "prs":
        return { className: "text-success-foreground", icon: "GitPullRequestArrow", share: 1, value: WHOLE.format(hint.count), title: hint.count === 1 ? "PR open for over a week" : "PRs open for over a week", text: `The oldest is #${hint.oldest.pr.number} ${hint.oldest.pr.title}, from ${SHORT_DATE.format(hint.oldest.pr.openedAt)}.`, go: hint.count === 1 ? "Open it" : "Open the oldest" };
    }
  };
  return (
    <section aria-label="What to improve">
      <h3 className="mb-2 px-1 text-[13px] leading-5 font-semibold">What to improve</h3>
      {hints.length === 0 ? (
        <p className="group/row flex items-center gap-3 rounded-2xl border border-border px-4 py-3 text-[13px] leading-5 text-muted-foreground [--orb:34px]">
          <Dial share={1} className="text-success-foreground"><Icon name="Coffee" className="size-full" /></Dial>
          Nothing stands out: no run of failures, long waits or oversized threads.
        </p>
      ) : (
        <ul className={cn("grid gap-2.5", hints.length === 2 && "@lg:grid-cols-2", hints.length > 2 && "@lg:grid-cols-3")}>
          {hints.map((hint, i) => {
            const { className, icon, share, value, title, text, go, onPress } = lookOf(hint);
            const leads = hint.kind === "prs" || onPress !== undefined;
            const content = (
              <>
                <Aura className={className} />
                <span className="relative flex w-full items-center gap-3 [--orb:44px]">
                  <Dial share={share} className={className}><Icon name={icon} className="size-full" /></Dial>
                  <span className={cn("text-3xl leading-9 font-semibold tracking-tight tabular-nums", className)}><Roll text={value} /></span>
                </span>
                <span className="relative mt-3 text-[13px] leading-5 font-medium text-foreground">{title}</span>
                <span className="relative mt-1 mb-3 text-xs leading-4.5 text-muted-foreground">{text}</span>
                {leads ? <span className="relative mt-auto flex"><Go className={className}>{go}</Go></span> : null}
              </>
            );
            return (
              <li key={hint.kind} style={rise(i * 2).style} className={rise(0).className}>
                {hint.kind === "prs" ? (
                  <PrLink pr={hint.oldest.pr} myPrs={myPrs} onNavigate={() => {}} className={cn(CARD, CARD_LINK)}>
                    {content}
                  </PrLink>
                ) : onPress ? (
                  <button type="button" onClick={onPress} className={cn(CARD, CARD_LINK)}>
                    {content}
                  </button>
                ) : (
                  <div className={CARD}>{content}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
