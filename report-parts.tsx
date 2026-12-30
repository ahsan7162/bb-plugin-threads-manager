// What the report's pages are made of: numbers that roll, tiles, rings that fill, and rows for
// threads, pull requests, projects and models.
import { createContext, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { experimental_useSidebarThreads as useSidebarThreads, useBbNavigate, type PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type { PullRequest, ThreadPr } from "./contract";
import { AgentCard, BesideCard, rise, TileGround } from "./hover-card";
import { GLOW, ORB_ENTER, ROW_ENTER, SPRING, staggerOf, useListMotion } from "./motion";
import { DONE, FAILED, Orb, ProviderLogo, RUNNING, Sparks, STATUS_LOOKS, textColourOf, ThreadOrb, type StatusLook } from "./orb";
import { formatAge, formatDuration, rowBadge } from "./organize";
import { PR_STATES, PrCard, PrLink, prPlace } from "./pull-requests";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

export const COMPACT = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
export const WHOLE = new Intl.NumberFormat("en-US");
export const DATE = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric" });
export const SHORT_DATE = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
export const PERCENT = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 0 });
export const many = (n: number, one: string) => `${WHOLE.format(n)} ${one}${n === 1 ? "" : "s"}`;

/** What every project and thread has a number for. */
export type Count = "runs" | "ms" | "tokens";
export interface FigureLook {
  icon: string;
  colour: string;
  label: string;
}
/** Each number has its colour wherever it shows. Red is left to failures. */
export const COUNTS: Record<Count, FigureLook & { head: string; short: (n: number) => string; text: (n: number) => string }> = {
  runs: { icon: "Play", colour: "text-[#257de0] dark:text-[#338ced]", label: "Agent runs", head: "runs", short: WHOLE.format, text: (n) => many(n, "run") },
  ms: { icon: "Clock", colour: "text-teal-600", label: "Time agents ran", head: "time", short: formatDuration, text: (n) => `${formatDuration(n)} of runs` },
  tokens: { icon: "Sparkles", colour: "text-pink-600 dark:text-pink-500", label: "New tokens", head: "new tokens", short: COMPACT.format, text: (n) => `${COMPACT.format(n)} new tokens` },
};

const DIGITS = [..."0123456789"];
/** A number whose digits roll to their new value. It starts from zeros, so it rolls up as the page opens. */
export function Roll({ text }: { text: string }) {
  const [shown, setShown] = useState(() => text.replace(/\d/g, "0"));
  useEffect(() => {
    const frame = requestAnimationFrame(() => setShown(text));
    return () => cancelAnimationFrame(frame);
  }, [text]);
  return (
    <span className="inline-flex whitespace-pre">
      <span className="sr-only">{text}</span>
      {[...shown].map((char, i) => (
        // Keyed from the right, so the ones stay the ones when a digit is added.
        <span key={shown.length - i} aria-hidden className={cn("inline-block select-none", /\d/.test(char) && "relative h-[1lh] overflow-hidden")}>
          {/\d/.test(char) ? (
            <>
              <span className="invisible">0</span>
              <span style={{ transform: `translateY(-${Number(char) * 10}%)` }} className="absolute inset-x-0 top-0 flex flex-col transition-transform duration-700 ease-[cubic-bezier(0.3,1.2,0.4,1)] motion-reduce:transition-none">
                {DIGITS.map((digit) => (
                  <span key={digit}>{digit}</span>
                ))}
              </span>
            </>
          ) : (
            char
          )}
        </span>
      ))}
    </span>
  );
}

/** One of the page's big numbers. `onPress` makes it a button; `on` says it is the one that is shown. */
export function Tile({ look, value, title, note, at, on, disabled, onPress }: { look: FigureLook; value: string; title?: string; note: string | null; at: number; on?: boolean; disabled?: boolean; onPress?: () => void }) {
  const className = "group/tile relative flex size-full min-w-0 flex-col items-start overflow-hidden rounded-2xl p-3.5 text-left";
  const content = (
    <>
      <TileGround icon={look.icon} colour={look.colour} ring={on} lit={on} />
      <span className="relative flex w-full items-center gap-2 text-xs leading-4 text-muted-foreground">
        <Icon name={look.icon} aria-hidden className={cn("size-4 shrink-0 group-hover/tile:animate-[tl-hello_600ms_ease-in-out] motion-reduce:animate-none", look.colour)} />
        <span className="truncate">{look.label}</span>
      </span>
      <span title={title} className="relative mt-2 text-[26px] leading-8 font-semibold tracking-tight tabular-nums @xl:text-[30px] @xl:leading-9">
        <Roll text={value} />
      </span>
      <span className="relative mt-0.5 min-h-4 text-xs leading-4 text-muted-foreground tabular-nums">{note}</span>
    </>
  );
  return (
    <li style={rise(at).style} className={cn("flex min-w-0", rise(0).className)}>
      {onPress ? (
        <button
          type="button"
          aria-pressed={on}
          disabled={disabled}
          onClick={onPress}
          className={cn(className, "transition-[translate,scale] duration-250 enabled:cursor-pointer enabled:hover:-translate-y-1 enabled:active:scale-96 focus-visible:outline-2 focus-visible:outline-ring motion-reduce:transition-none", SPRING)}
        >
          {content}
        </button>
      ) : (
        <div className={className}>{content}</div>
      )}
    </li>
  );
}
export const TILES = "grid grid-cols-2 gap-2.5 @xl:grid-cols-4";

/** An icon in a ring that is drawn as far as `share`, 0 to 1. `--orb` on a parent sets the size. */
export function Dial({ share, className, children }: { share: number; className: string; children: ReactNode }) {
  return (
    <span aria-hidden className={cn("relative flex size-(--orb) shrink-0 items-center justify-center", className)}>
      <span className="absolute inset-0 rounded-full bg-current opacity-12" />
      <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="2" className="absolute inset-0 size-full -rotate-90">
        <circle cx="16" cy="16" r="15" opacity="0.2" />
        <circle
          cx="16"
          cy="16"
          r="15"
          pathLength="100"
          strokeDasharray="100"
          strokeLinecap="round"
          style={{ strokeDashoffset: 100 - 100 * Math.min(1, Math.max(0, share)) }}
          className="animate-[tl-dial_1100ms_cubic-bezier(0.22,1,0.36,1)_150ms_backwards] transition-[stroke-dashoffset] duration-700 motion-reduce:animate-none"
        />
      </svg>
      <span className="relative flex size-1/2 items-center justify-center group-hover/row:animate-[tl-hello_550ms_ease-out] motion-reduce:animate-none!">{children}</span>
    </span>
  );
}

/** Its rays turn when its row is pointed at. */
export const Sun = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" className="size-full" aria-hidden>
    <circle cx="12" cy="12" r="4.8" fill="currentColor" stroke="none" />
    <g className={cn("origin-center transition-[rotate] duration-700 group-hover/row:rotate-90 motion-reduce:transition-none", SPRING)}>
      {Array.from({ length: 8 }, (_, i) => (
        <path key={i} d="M12 1.8v2.4" transform={`rotate(${i * 45} 12 12)`} />
      ))}
    </g>
  </svg>
);
export const Moon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" className="size-full" aria-hidden>
    <path d="M20.5 14.6A8.8 8.8 0 1 1 9.4 3.5a7.2 7.2 0 0 0 11.1 11.1Z" />
  </svg>
);

/** Which way `at` moved last: 1 on, -1 back, 0 not yet. */
export function useWay(at: number): number {
  const [last, setLast] = useState({ at, way: 0 });
  if (last.at !== at) setLast({ at, way: Math.sign(at - last.at) });
  return last.way;
}
/** Comes in from the side it lies on. */
export const slide = (way: number) => ({
  className: "animate-in fade-in duration-350 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:[--tw-enter-translate-x:0]!",
  style: { ["--tw-enter-translate-x" as string]: `${way * 36}px` } as CSSProperties,
});

/** A titled list: one highlight follows the pointer through its rows, and they glide when their order changes. */
export function Section({ title, at, id, action, children }: { title: ReactNode; at: number; id?: string; action?: ReactNode; children: ReactNode }) {
  const list = useRef<HTMLDivElement>(null);
  const glow = useRef<HTMLDivElement>(null);
  const motion = useListMotion(list, glow);
  return (
    <section id={id} style={rise(at).style} className={cn("scroll-mt-4", rise(at).className)}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-1">
        <h3 className="text-[13px] leading-5 font-semibold">{title}</h3>
        {action}
      </div>
      <div className="rounded-2xl border border-border p-1.5">
        <div ref={list} {...motion} className="relative flex flex-col [--orb:30px]">
          <div ref={glow} aria-hidden style={{ opacity: 0 }} className={GLOW} />
          {children}
        </div>
      </div>
    </section>
  );
}
export const Quiet = ({ children }: { children: ReactNode }) => <p className="relative px-2.5 py-2 text-xs leading-5 text-muted-foreground">{children}</p>;

const ROW_BOX = "group/row relative flex w-full min-w-0 items-center gap-3 rounded-xl px-2.5 py-2 text-left";
export const ROW = cn(ROW_BOX, "cursor-pointer transition-[scale] duration-200 active:scale-[0.985] focus-visible:outline-2 focus-visible:outline-ring motion-reduce:transition-none", SPRING);
/** What a list's row needs to glide, take the highlight and come in after the one above it. */
const inList = (id: string, at: number) => ({ "data-glide": id, "data-glow": "", style: { ["--stagger" as string]: staggerOf(at) } as CSSProperties });

/** Not for a click in the row's card: React sends that one up to the row as well. */
const onRow = (act: () => void) => (event: MouseEvent<HTMLElement>) => {
  if (event.currentTarget.contains(event.target as Node)) act();
};

const Known = createContext<ReadonlyMap<string, PluginSidebarThread>>(new Map());
/** The threads the sidebar has, for the rows inside: their logos, and their cards. */
export function KnownThreads({ children }: { children: ReactNode }) {
  const { threads } = useSidebarThreads();
  const known = useMemo(() => new Map(threads.map((thread) => [thread.id, thread])), [threads]);
  return <Known.Provider value={known}>{children}</Known.Provider>;
}

/** Who ran a thread, in the look of what became of it that day. Point at it for how it is now. An archived or deleted thread has neither logo nor card. */
function Face({ id, look }: { id: string; look: StatusLook }) {
  const thread = useContext(Known).get(id);
  const face = (
    <span data-orb="" className="relative shrink-0 transition-[scale] duration-200 ease-out">
      <span className={cn("flex", ORB_ENTER)}>
        <Orb look={look}>{thread ? <ProviderLogo providerId={thread.providerId} /> : <Icon name="MessageSquare" className="size-full text-muted-foreground" />}</Orb>
      </span>
    </span>
  );
  if (!thread) return face;
  const now = STATUS_LOOKS[thread.indicator];
  const age = formatAge(Date.now() - thread.latestAttentionAt);
  return (
    <AgentCard
      under
      providerId={thread.providerId}
      threadId={id}
      trigger={face}
      about={{
        orb: <ThreadOrb thread={thread} />,
        title: thread.displayTitle,
        colour: now ? textColourOf(now.className) : "text-muted-foreground",
        state: now?.label ?? `Last active ${age === "now" ? "just now" : `${age} ago`}`,
        place: thread.environment?.branchName ?? null,
        running: rowBadge(thread)?.tone === "running",
      }}
    />
  );
}

export function ThreadRow({ glide, at, id, look, title, text, side }: { glide: string; at: number; id: string; look: StatusLook; title: string; text: string; side: ReactNode }) {
  const navigate = useBbNavigate();
  return (
    <button type="button" onClick={onRow(() => navigate.toThread(id))} {...inList(glide, at)} className={cn(ROW, ROW_ENTER)}>
      <Face id={id} look={look} />
      <RowText title={title} text={text} side={side} />
    </button>
  );
}
const RowText = ({ title, text, side }: { title: string; text: string; side: ReactNode }) => (
  <>
    <span className="min-w-0 flex-1">
      <span className="block truncate text-[13px] leading-5 font-medium">{title}</span>
      <span className="block truncate text-xs leading-4 text-muted-foreground tabular-nums" title={text}>
        {/* Beside a long one there would be no room for the title. */}
        <span className="@lg:hidden">{side} · </span>
        {text}
      </span>
    </span>
    <span className="hidden shrink-0 text-xs leading-4 text-muted-foreground tabular-nums @lg:block">{side}</span>
  </>
);

export function PrDisc({ pr, burst = false }: { pr: PullRequest; burst?: boolean }) {
  const state = PR_STATES[pr.state];
  return (
    <span className={cn("relative flex size-(--orb) items-center justify-center", state.className)}>
      <span className="absolute inset-0 rounded-full bg-current opacity-15" aria-hidden />
      {burst ? <Sparks /> : null}
      <Icon name={state.icon} className="relative size-1/2 group-hover/row:animate-[tl-hello_550ms_ease-out] motion-reduce:animate-none!" aria-hidden />
    </span>
  );
}

/** The PR, with its way to a merge in a card, and next to it the thread that made it. A merged one is worth a few sparks. */
export function PrRow({ glide, at, line, what, myPrs, titleOf }: { glide: string; at: number; line: ThreadPr; what: string; myPrs: boolean; titleOf: (line: ThreadPr) => string }) {
  const navigate = useBbNavigate();
  const [over, setOver] = useState(false);
  const { pr } = line;
  return (
    <div {...inList(glide, at)} onPointerEnter={() => setOver(true)} onPointerLeave={() => setOver(false)} className={cn("group/row relative flex items-center rounded-xl pl-2.5 transition-[scale] duration-200 active:scale-[0.985] motion-reduce:transition-none", SPRING, ROW_ENTER)}>
      {/* The card has links of its own, so it is beside the row's link and not in it. The disc is that link once more, for the pointer. */}
      <BesideCard
        under
        closeDelay={500}
        className="w-84"
        trigger={
          <PrLink pr={pr} myPrs={myPrs} onNavigate={() => {}} tabIndex={-1} aria-hidden data-orb="" className="relative shrink-0 transition-[scale] duration-200 ease-out">
            <span className={cn("flex", ORB_ENTER)}>
              <PrDisc pr={pr} burst={over && pr.state === "merged"} />
            </span>
          </PrLink>
        }
      >
        <PrCard prs={[pr]} myPrs={myPrs} onNavigate={() => {}} />
      </BesideCard>
      <PrLink pr={pr} myPrs={myPrs} onNavigate={() => {}} className="flex min-w-0 flex-1 items-center gap-3 rounded-xl py-2 pr-1 pl-3 focus-visible:outline-2 focus-visible:outline-ring">
        <RowText title={pr.title} text={prPlace(pr)} side={what} />
      </PrLink>
      <button
        type="button"
        title={`Open its thread: ${titleOf(line)}`}
        aria-label={`Open its thread: ${titleOf(line)}`}
        onClick={() => navigate.toThread(line.threadId)}
        className={cn("relative mr-1 shrink-0 cursor-pointer rounded-full p-2 text-muted-foreground transition-[background-color,color,scale] duration-200 hover:scale-110 hover:bg-state-active hover:text-foreground active:scale-90 motion-reduce:transition-none", SPRING)}
      >
        <Icon name="MessageSquare" className="size-4" aria-hidden />
      </button>
    </div>
  );
}

/** A row's share of the largest one's, where there is room for it. */
export function Meter({ share, by }: { share: number; by: Count }) {
  return (
    <span aria-hidden className={cn("hidden h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-state-hover @xl:block", COUNTS[by].colour)}>
      <span style={{ width: `${share * 100}%` }} className={cn("block h-full origin-left rounded-full bg-current transition-[width,background-color] duration-600 animate-[tl-fill_700ms_cubic-bezier(0.22,1,0.36,1)_both] motion-reduce:animate-none motion-reduce:transition-none", SPRING)} />
    </span>
  );
}
const COLUMNS = "grid-cols-[2.75rem_4rem_5.25rem] text-right text-xs leading-4 tabular-nums";
/** Read out always, and shown where the number stands alone, away from its head. */
const Unit = ({ children }: { children: ReactNode }) => <span className="font-normal text-muted-foreground @lg:sr-only">{children}<span className="sr-only">, </span></span>;
/** The three facts at the right edge of a row; the one the list goes by stands out, and is the only one where there is no room. */
export function Facts({ by, runs, time, tokens, exact }: { by: Count; runs: number; time?: string; tokens: string; exact?: string }) {
  const tone = (count: Count) => cn("transition-colors duration-200", count === by ? "font-medium text-foreground" : "hidden text-muted-foreground @lg:block");
  return (
    <span className={cn("shrink-0 @lg:grid", COLUMNS)}>
      <span className={tone("runs")}>{WHOLE.format(runs)}<Unit> {runs === 1 ? "run" : "runs"}</Unit></span>
      <span className={tone("ms")}>{time}{time ? <span className="sr-only">, </span> : null}</span>
      <span className={tone("tokens")} title={exact}>{tokens}<Unit> new tokens</Unit></span>
    </span>
  );
}
/** The heads over those facts: press one, and the list goes by it. */
export function FactHeads({ by, onSort, without }: { by: Count; onSort: (by: Count) => void; without?: Count }) {
  return (
    <div role="group" aria-label="Sort by" className="relative flex justify-end px-2.5 pb-0.5">
      <span className={cn("flex shrink-0 gap-4 @lg:grid @lg:gap-0", COLUMNS)}>
        {(["runs", "ms", "tokens"] as const).map((count) =>
          count === without ? (
            <span key={count} className="hidden @lg:block" />
          ) : (
            <button
              key={count}
              type="button"
              aria-pressed={count === by}
              onClick={() => onSort(count)}
              className={cn(
                "group/head relative cursor-pointer rounded-md py-1.5 text-right transition-[color,scale] duration-150 hover:text-foreground active:scale-92 focus-visible:outline-2 focus-visible:outline-ring motion-reduce:transition-none",
                count === by ? "font-medium text-foreground" : "text-muted-foreground",
              )}
            >
              {COUNTS[count].head}
              <span aria-hidden className={cn("absolute right-0 bottom-0.5 h-0.5 w-6 origin-right rounded-full bg-current transition-[scale] duration-300 motion-reduce:transition-none", SPRING, COUNTS[count].colour, count === by ? "scale-x-100" : "scale-x-0 group-hover/head:scale-x-50")} />
            </button>
          ),
        )}
      </span>
    </div>
  );
}

/** A thread and its three facts; `title` null when bb no longer has it. */
export function ThreadFacts({ at, by, id, title, runs, failed, ms, tokens, running = false, className }: { at: number; by: Count; id: string; title: string | null; runs: number; failed: number; ms: number; tokens: number | null; running?: boolean; className?: string }) {
  const navigate = useBbNavigate();
  const look: StatusLook = failed > 0 ? FAILED : running ? RUNNING : { ...DONE, label: "" };
  return (
    <button type="button" disabled={title === null} onClick={onRow(() => navigate.toThread(id))} {...inList(id, at)} className={cn(ROW, "py-1.5 disabled:cursor-default disabled:active:scale-100", ROW_ENTER, className)}>
      <Face id={id} look={look} />
      <span className="min-w-0 flex-1 truncate text-[13px] leading-5 group-disabled/row:text-muted-foreground">{title ?? "A deleted thread"}</span>
      {failed > 0 ? <span className="shrink-0 rounded-full bg-destructive-text/12 px-2 py-0.5 text-[11px] leading-4 font-medium text-destructive-text">{failed} failed</span> : null}
      {running ? <span title="Still running" className="hidden shrink-0 rounded-full bg-sky-500/12 px-2 py-0.5 text-[11px] leading-4 font-medium text-sky-500 @xl:block">still running</span> : null}
      <Facts
        by={by}
        runs={runs}
        time={formatDuration(ms)}
        tokens={tokens !== null && !(running && tokens === 0) ? COMPACT.format(tokens) : running ? "not yet" : runs > 0 ? "unknown" : "0"}
        exact={tokens === null ? undefined : WHOLE.format(tokens)}
      />
    </button>
  );
}

/** Projects or models, by the number the page goes by. A row without that number, like a model's time, goes by its tokens. */
export function Shares({ title, icon, at, rows, by, onSort, children }: { title: string; icon: string; at: number; rows: { name: string; runs: number; ms?: number; tokens: number }[]; by: Count; onSort: (by: Count) => void; children?: ReactNode }) {
  if (rows.length === 0) return null;
  const timed = rows[0]!.ms !== undefined;
  const go = by === "ms" && !timed ? "tokens" : by;
  const sorted = [...rows].sort((a, b) => (b[go] ?? 0) - (a[go] ?? 0));
  const most = Math.max(1, sorted[0]![go] ?? 0);
  return (
    <Section title={title} at={at}>
      <FactHeads by={go} onSort={onSort} without={timed ? undefined : "ms"} />
      {sorted.map((row, i) => (
        <div key={row.name} {...inList(row.name, i)} className={cn(ROW_BOX, ROW_ENTER)}>
          <span data-orb="" className={cn("relative flex size-7 shrink-0 items-center justify-center rounded-full transition-[scale] duration-200 ease-out", COUNTS[go].colour)}>
            <span aria-hidden className="absolute inset-0 rounded-full bg-current opacity-12" />
            <Icon name={icon} aria-hidden className="relative size-3.5 group-hover/row:animate-[tl-hello_550ms_ease-out] motion-reduce:animate-none!" />
          </span>
          <span className="min-w-0 flex-1 truncate text-[13px] leading-5 font-medium @xl:w-44 @xl:flex-none" title={row.name}>{row.name}</span>
          <Meter share={(row[go] ?? 0) / most} by={go} />
          <Facts by={go} runs={row.runs} time={row.ms === undefined ? undefined : formatDuration(row.ms)} tokens={COMPACT.format(row.tokens)} exact={WHOLE.format(row.tokens)} />
        </div>
      ))}
      {children}
    </Section>
  );
}
export const NO_MODEL = "Not split by model";
export const NO_RUNS = <Quiet>0 runs: used by subagents, or by a run that began the day before.</Quiet>;

/** A card that leads somewhere, or one that only says something. */
export const CARD = "group/row relative flex size-full flex-col items-start overflow-hidden rounded-2xl border border-border bg-card p-4 text-left shadow-sm [--ground:var(--card)]";
export const CARD_LINK = cn("cursor-pointer transition-[translate,scale,box-shadow] duration-300 hover:-translate-y-1 hover:shadow-md active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-ring motion-reduce:transition-none", SPRING);
/** What a press on the card does; its arrow comes out when the card is pointed at. */
export const Go = ({ className, children }: { className: string; children: ReactNode }) => (
  <span className={cn("relative flex shrink-0 items-center rounded-full px-2.5 py-1 text-xs leading-4 font-medium", className)}>
    <span className="absolute inset-0 rounded-full bg-current opacity-12 transition-opacity duration-200 group-hover/row:opacity-20" aria-hidden />
    <span className="relative">{children}</span>
    <span aria-hidden className={cn("relative grid grid-cols-[0fr] transition-[grid-template-columns] duration-300 group-hover/row:grid-cols-[1fr] group-focus-visible/row:grid-cols-[1fr] motion-reduce:transition-none", SPRING)}>
      <span className="overflow-hidden">
        <Icon name="ArrowRight" className="ml-1 size-3.5" />
      </span>
    </span>
  </span>
);
