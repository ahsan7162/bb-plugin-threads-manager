// What a subagent did, drawn twice: a strip with a bar for each step, and the steps themselves as
// chapters, each opened by something the subagent said.
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { Markdown } from "@get-bb/plugin-sdk/app";
import { ALL_STEPS, chaptersOf, formatTook, isFiltering, matchesStep, type StepChapter, type StepFilter, type StepKind, type SubagentStep } from "./organize";
import { Elapsed } from "./live-step";
import { rise } from "./hover-card";
import { SPRING } from "./motion";
import { StepContent } from "./step-content";
import { REDUCED_MOTION_QUERY } from "@/components/ui/hooks/use-media-query";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

/** Checked in this order for contrast and colour blindness, on light and on dark. Red is only for failures, so no orange. */
const LOOKS: Record<StepKind | "failed" | "slow", { one: string; many: string; icon: string; colour: string }> = {
  command: { one: "shell command", many: "shell commands", icon: "Terminal", colour: "text-blue-600 dark:text-blue-500" },
  edit: { one: "code change", many: "code changes", icon: "EditFile", colour: "text-violet-600 dark:text-violet-500" },
  read: { one: "file read", many: "files read", icon: "FileText", colour: "text-teal-600" },
  image: { one: "image", many: "images", icon: "Eye", colour: "text-lime-600" },
  tool: { one: "tool call", many: "tool calls", icon: "Toolbox", colour: "text-pink-600 dark:text-pink-500" },
  message: { one: "message", many: "messages", icon: "MessageSquare", colour: "text-muted-foreground" },
  failed: { one: "failed", many: "failed", icon: "CircleX", colour: "text-destructive-text" },
  slow: { one: "over 10s", many: "over 10s", icon: "Clock", colour: "text-muted-foreground" },
};
const KINDS: readonly StepKind[] = ["command", "edit", "read", "image", "tool", "message"];
const colourOf = (step: SubagentStep) => LOOKS[step.state === "failed" ? "failed" : step.kind].colour;

const countOf = (steps: readonly SubagentStep[], filter: StepFilter) => steps.filter((step) => matchesStep(step, filter)).length;
/** The filters these steps have a use for, each with how many it would show now and the filter a click on it gives. */
function optionsOf(steps: readonly SubagentStep[], filter: StepFilter) {
  const { kinds, failed, slow } = filter;
  return [
    ...KINDS.map((id) => ({ id, on: kinds.includes(id), only: { kinds: [id] }, next: { kinds: kinds.includes(id) ? kinds.filter((kind) => kind !== id) : [...kinds, id] } })),
    { id: "failed" as const, on: failed, only: { failed: true }, next: { failed: !failed } },
    { id: "slow" as const, on: slow, only: { slow: true }, next: { slow: !slow } },
  ]
    .filter(({ only }) => countOf(steps, { ...ALL_STEPS, ...only }) > 0)
    .map(({ id, on, only, next }) => ({ id, on, n: countOf(steps, { ...filter, ...only }), next: { ...filter, ...next } }));
}

/** Percent of the strip, on a log scale up to a minute: most steps take under a second, a few take many. */
const barHeight = (ms: number) => 14 + 86 * Math.min(1, Math.log10(1 + ms / 100) / Math.log10(601));

/**
 * A bar per step, coloured by what it is and as tall as it took, and under it the kinds as chips
 * that filter. The bars are for the pointer only: the step list says the same in words.
 */
export function Activity({
  steps,
  filter,
  onFilter,
  onPick,
}: {
  steps: readonly SubagentStep[];
  filter: StepFilter;
  onFilter: (filter: StepFilter) => void;
  onPick: (step: SubagentStep) => void;
}) {
  const bars = steps.filter((step) => step.kind !== "message");
  const [at, setAt] = useState<number | null>(null);
  /** The bars there from the start grow in turn; one that joins later grows at once. */
  const first = useRef(bars.length);
  const pointed = at === null ? undefined : bars[at];
  if (bars.length === 0) return null;
  const barUnder = (event: PointerEvent<HTMLElement> | React.MouseEvent<HTMLElement>) => {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    return Math.min(bars.length - 1, Math.max(0, Math.floor(((event.clientX - left) / width) * bars.length)));
  };
  return (
    <div className="flex flex-col gap-2.5">
      <div aria-hidden>
        <div
          onPointerMove={(event) => setAt(barUnder(event))}
          onPointerLeave={() => setAt(null)}
          onClick={(event) => onPick(bars[barUnder(event)]!)}
          style={{ maxWidth: bars.length * 16, gap: `min(3px, ${28 / bars.length}%)` }}
          className="flex h-14 cursor-pointer items-end"
        >
          {bars.map((step, i) => (
            <span
              key={step.id}
              style={{ height: `${step.state === "running" ? 100 : barHeight(step.ms ?? 0)}%` }}
              className={cn(
                "min-w-0 flex-1 origin-bottom transition-[opacity,scale,height] duration-250",
                SPRING,
                colourOf(step),
                !matchesStep(step, filter) ? "opacity-15" : at !== null && at !== i && "opacity-45",
                at === i && "scale-y-112",
              )}
            >
              <span
                style={{ animationDelay: i < first.current ? `${Math.min(i * 7, 600)}ms` : "0ms" }}
                className={cn(
                  "block size-full origin-bottom rounded-full bg-current motion-reduce:animate-none",
                  step.state === "running" ? "animate-pulse" : "animate-[tl-grow_520ms_cubic-bezier(0.34,1.56,0.64,1)_both]",
                )}
              />
            </span>
          ))}
        </div>
        <p className="mt-2 flex h-4 items-center gap-2 text-xs leading-4 text-muted-foreground">
          {pointed ? (
            <>
              <Icon name={pointed.icon} fallback="Wrench" className={cn("size-3.5 shrink-0", colourOf(pointed))} />
              <span className={cn("truncate text-foreground", pointed.kind === "command" && pointed.about === null && "font-mono text-[11px]")}>{pointed.about ?? (pointed.text || pointed.verb)}</span>
              {pointed.ms === null ? null : <span className="ml-auto shrink-0 tabular-nums">{formatTook(pointed.ms)}</span>}
            </>
          ) : (
            <span className="truncate">A bar per step. The taller, the longer it took.</span>
          )}
        </p>
      </div>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Show only">
        {optionsOf(bars, filter)
          .filter(({ id }) => id !== "slow")
          .map(({ id, on, n, next }) => (
            <button
              key={id}
              type="button"
              aria-pressed={on}
              onClick={() => onFilter(next)}
              className={cn(
                "group/chip relative flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs leading-4 font-medium whitespace-nowrap transition-[opacity,scale] duration-200 hover:scale-105 active:scale-92 motion-reduce:transition-none",
                SPRING,
                n === 0 && !on && "opacity-45",
              )}
            >
              <span
                aria-hidden
                className={cn("absolute inset-0 rounded-full bg-current transition-opacity duration-150", LOOKS[id].colour, on ? "opacity-25" : "opacity-10 group-hover/chip:opacity-20")}
              />
              {on ? <span aria-hidden className={cn("absolute inset-0 rounded-full border-[1.5px] border-current", LOOKS[id].colour)} /> : null}
              <Icon
                key={String(on)}
                name={on ? "Check" : LOOKS[id].icon}
                fallback="Wrench"
                className={cn("relative size-3.5", LOOKS[id].colour, on && "animate-[tl-pop_320ms_cubic-bezier(0.22,1,0.36,1)_both] motion-reduce:animate-none")}
                aria-hidden
              />
              <span className="relative tabular-nums">{n}</span>
              <span className="relative">{n === 1 ? LOOKS[id].one : LOOKS[id].many}</span>
            </button>
          ))}
      </div>
    </div>
  );
}

/** What to show of the steps: kinds, as many as you like, then only the failed or slow ones, or the ones with some words. */
export function StepFilters({ steps, filter, onFilter }: { steps: readonly SubagentStep[]; filter: StepFilter; onFilter: (filter: StepFilter) => void }) {
  const field = useRef<HTMLInputElement>(null);
  const { query } = filter;
  const filtering = isFiltering(filter);
  return (
    <div className="flex flex-col gap-2" role="search" aria-label="Filter steps">
      <div className="relative">
        <Icon name="Search" className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <input
          ref={field}
          type="text"
          role="searchbox"
          aria-label="Find in steps"
          placeholder="Find a command, file or word"
          value={query}
          onChange={(event) => onFilter({ ...filter, query: event.target.value })}
          onKeyDown={(event) => event.key === "Escape" && query && onFilter({ ...filter, query: "" })}
          className="h-9 w-full rounded-xl border border-border bg-state-hover/40 pr-36 pl-9 text-[13px] outline-none transition-[border-color,background-color,box-shadow] duration-150 ease-out placeholder:text-muted-foreground hover:bg-state-hover/70 focus:border-primary/60 focus:bg-background focus:shadow-[0_0_0_3px_color-mix(in_oklab,var(--primary)_16%,transparent)] pointer-coarse:text-base"
        />
        <span className="absolute top-1/2 right-1.5 flex -translate-y-1/2 items-center gap-1 text-[11px] text-muted-foreground tabular-nums">
          <span role="status">{filtering ? `${countOf(steps, filter)} of ${steps.length}` : null}</span>
          {filtering ? (
            <button
              type="button"
              onClick={() => {
                onFilter(ALL_STEPS);
                field.current?.focus();
              }}
              className="flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 font-medium text-foreground transition-[background-color,scale] duration-150 animate-in fade-in zoom-in-75 hover:bg-state-hover active:scale-95 motion-reduce:animate-none"
            >
              <Icon name="X" className="size-3" aria-hidden />
              Clear
            </button>
          ) : null}
        </span>
      </div>
      {/* One line to swipe when narrow, so the bar stays low over the steps. */}
      <div className="-mx-1 -my-1 flex gap-1 overflow-x-auto px-1 py-1 [scrollbar-width:none] @lg:flex-wrap @lg:overflow-visible" role="group" aria-label="Show only">
        {optionsOf(steps, filter).map(({ id, on, n, next }) => (
          <button
            key={id}
            type="button"
            aria-pressed={on}
            onClick={() => onFilter(next)}
            className={cn(
              "group/dot flex shrink-0 cursor-pointer items-center gap-2 rounded-full px-2.5 py-1 text-xs leading-4 whitespace-nowrap text-muted-foreground transition-[background-color,color,opacity,scale] duration-150 hover:bg-state-hover hover:text-foreground active:scale-95 motion-reduce:transition-none",
              on && "bg-state-active text-foreground hover:bg-state-active",
              n === 0 && !on && "opacity-45",
            )}
          >
            <span
              aria-hidden
              className={cn(
                "size-2 rounded-full bg-current transition-[scale,box-shadow] duration-250 group-hover/dot:scale-140 motion-reduce:transition-none",
                SPRING,
                LOOKS[id].colour,
                on && "scale-125 shadow-[0_0_0_3px_color-mix(in_oklab,currentColor_28%,transparent)]",
              )}
            />
            <span className="inline-block first-letter:uppercase">{LOOKS[id].many}</span>
            <span className="tabular-nums opacity-70">{n}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Mount it anew when filtering starts or stops. `target`: the step to show, picked on the strip; a new object each time, so the same one can be picked again. */
export function StepList({
  threadId,
  subagentId,
  steps,
  filter,
  target,
}: {
  threadId: string;
  subagentId: string;
  steps: readonly SubagentStep[];
  filter: StepFilter;
  target: { id: string } | null;
}) {
  // Filtered inside its chapter, or a step would move under a message that was not said before it.
  const chapters = chaptersOf(steps)
    .map(({ id, message, steps: own }) => ({ id, message: message && matchesStep(message, filter) ? message : null, steps: own.filter((step) => matchesStep(step, filter)) }))
    .filter((chapter) => chapter.message !== null || chapter.steps.length > 0);
  return (
    <ol className="flex flex-col">
      {chapters.map((chapter, i) => (
        <Chapter key={chapter.id} threadId={threadId} subagentId={subagentId} chapter={chapter} whole={isFiltering(filter)} target={target} index={i} last={i === chapters.length - 1} />
      ))}
    </ol>
  );
}

/** A longer stretch of steps opens folded to its last ones. */
const TAIL = 5;
const MAX_BEADS = 14;

function Chapter({
  threadId,
  subagentId,
  chapter: { message, steps },
  whole,
  target,
  index,
  last,
}: {
  threadId: string;
  subagentId: string;
  chapter: StepChapter;
  whole: boolean;
  target: { id: string } | null;
  index: number;
  last: boolean;
}) {
  const holdsTarget = target !== null && steps.some((step) => step.id === target.id);
  const [open, setOpen] = useState(holdsTarget);
  // Opened once for each pick, so it can be folded again after.
  const [picked, setPicked] = useState(target);
  if (target !== picked) {
    setPicked(target);
    if (holdsTarget) setOpen(true);
  }
  // Set once, so a run you watch adds rows and never takes away one you are reading. Folding one or
  // two would only trade them for the button.
  const [fold] = useState(whole || steps.length <= TAIL + 2 ? 0 : steps.length - TAIL);
  const early = steps.slice(0, fold);
  const arrive = rise(Math.min(index, 8));
  return (
    <li style={arrive.style} className={cn("relative flex flex-col gap-1 pb-4", arrive.className)}>
      {/* The rail the nodes sit on; it ends with the last one. */}
      <span aria-hidden className={cn("absolute top-3 left-3 w-px bg-border", last ? "bottom-8" : "-bottom-3")} />
      {message ? (
        <div className="relative mb-1 flex items-start gap-3">
          <Node colour="text-foreground" icon={message.icon} />
          <div className="min-w-0 rounded-2xl rounded-tl-md bg-state-hover px-3.5 py-2">
            <Markdown content={message.text} className="text-[13px]" />
          </div>
        </div>
      ) : null}
      {early.length > 0 ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="group/fold relative flex h-8 cursor-pointer items-center gap-2.5 self-start rounded-full pr-3 pl-9 text-xs text-muted-foreground transition-colors duration-150 hover:bg-state-hover hover:text-foreground"
        >
          <span aria-hidden className="absolute left-0 flex size-6 items-center justify-center rounded-full bg-(--ground) ring-1 ring-border ring-inset">
            <Icon name="ChevronDown" className={cn("size-3.5 transition-[rotate,translate] duration-250 group-hover/fold:-translate-y-0.5 motion-reduce:transition-none", SPRING, !open && "rotate-180")} />
          </span>
          <span aria-hidden className="flex items-center gap-1">
            {early.slice(-MAX_BEADS).map((step, i) => (
              <span
                key={step.id}
                style={{ transitionDelay: `${i * 18}ms` }}
                className={cn("size-1.5 rounded-full bg-current transition-transform duration-250 group-hover/fold:-translate-y-1", SPRING, colourOf(step))}
              />
            ))}
          </span>
          {open ? "Hide" : "Show"} {early.length} earlier steps
        </button>
      ) : null}
      {steps.length > 0 ? (
        <ol className="flex flex-col">
          {steps.slice(open ? 0 : fold).map((step) => (
            <Step key={step.id} threadId={threadId} subagentId={subagentId} step={step} target={target?.id === step.id ? target : null} />
          ))}
        </ol>
      ) : null}
    </li>
  );
}

/** Home folders in a line, as "~". */
const homeless = (text: string) => text.replace(/\/(?:Users|home)\/[^/\s]+/g, "~");
/** What fits on a narrow panel's line; anything longer can be opened. */
const FITS = 34;

function Step({ threadId, subagentId, step, target }: { threadId: string; subagentId: string; step: SubagentStep; target: { id: string } | null }) {
  const command = step.kind === "command";
  const tool = step.kind === "tool" && step.state !== "running";
  /** What a two-line row says first; the command or the tool's input goes small under it. */
  const title = step.about ?? (step.kind === "tool" && step.text ? step.verb : null);
  const visual = (step.kind === "image" || step.kind === "edit") && step.state !== "running";
  // An image, a diff, or why something failed: these show by themselves. Any other step opens on a click.
  const [toggled, setToggled] = useState(false);
  const open = (visual || ((command || tool) && step.state === "failed")) !== toggled;
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (target) row.current?.scrollIntoView({ block: "center", behavior: window.matchMedia(REDUCED_MOTION_QUERY).matches ? "auto" : "smooth" });
  }, [target]);
  const more = visual || command || tool || step.full !== null || step.text.length > FITS;
  const line = (
    <>
      <Node colour={colourOf(step)} icon={step.icon} running={step.state === "running"} />
      <span className="min-w-0 flex-1 truncate">
        {/* Its icon already says a command ran. */}
        {command && step.text ? <span className="sr-only">{step.verb} </span> : title === step.verb ? null : <span className="text-muted-foreground">{step.verb} </span>}
        {title === null ? null : <span className="block truncate text-[13px] text-foreground">{title}</span>}
        {title !== null && open ? null : (
          <span className={cn((command || title !== null) && "font-mono text-[11.5px]", title !== null && "mt-0.5 block truncate text-[11px] leading-4 text-muted-foreground")}>{homeless(step.text)}</span>
        )}
        {step.lines && step.state !== "running" ? (
          <span className="ml-2 font-mono text-[11px] tabular-nums">
            {step.lines.added > 0 ? <span className="text-success-foreground">+{step.lines.added}</span> : null}
            {step.lines.removed > 0 ? <span className="text-destructive-text"> −{step.lines.removed}</span> : null}
          </span>
        ) : null}
      </span>
      {more ? (
        <Icon
          name="ChevronDown"
          aria-hidden
          className={cn("size-3.5 shrink-0 text-muted-foreground opacity-0 transition-[opacity,rotate] duration-200 group-hover/step:opacity-100 group-focus-visible/step:opacity-100 pointer-coarse:opacity-60", open && "rotate-180 opacity-100")}
        />
      ) : null}
      <span className={cn("shrink-0 text-[11px] tabular-nums", step.state === "failed" ? "text-destructive-text" : step.state === "running" ? "text-sky-500" : "text-muted-foreground")}>
        {step.state === "failed" ? "failed " : null}
        {step.state === "running" ? <Elapsed since={step.startedAt} format={formatTook} /> : step.ms === null ? null : formatTook(step.ms)}
      </span>
    </>
  );
  const look = "group/step relative flex min-h-9 w-full items-center gap-3 rounded-xl py-1.5 pr-2.5 text-left text-xs leading-5 text-foreground/85";
  return (
    <li ref={row} className="relative scroll-my-16 animate-in fade-in duration-250">
      {target ? (
        <span aria-hidden className="pointer-events-none absolute inset-0 rounded-xl bg-primary/20 animate-out fade-out duration-1500 delay-300 [--tw-animation-fill-mode:both]" />
      ) : null}
      {more ? (
        <button type="button" aria-expanded={open} onClick={() => setToggled(!toggled)} className={cn(look, "cursor-pointer transition-colors duration-150 hover:bg-state-hover")}>
          {line}
        </button>
      ) : (
        <div className={look}>{line}</div>
      )}
      {(visual || command || tool) && open ? <StepContent threadId={threadId} subagentId={subagentId} step={step} /> : null}
      {!visual && !command && !tool && open ? (
        <pre className="relative mt-1 mb-2 ml-9 rounded-xl bg-state-hover px-3.5 py-2.5 font-mono text-[11.5px] leading-5 break-words whitespace-pre-wrap animate-[tl-rise_260ms_cubic-bezier(0.22,1,0.36,1)_both] motion-reduce:animate-none">
          {step.full ?? step.text}
        </pre>
      ) : null}
    </li>
  );
}

/** A stop on the rail. Its own ground hides the line behind it. */
function Node({ colour, icon, running = false }: { colour: string; icon: string; running?: boolean }) {
  return (
    <span aria-hidden className={cn("relative flex size-6 shrink-0 items-center justify-center rounded-full bg-(--ground)", colour)}>
      <span className="absolute inset-0 rounded-full bg-current opacity-14" />
      {running ? <span className="absolute inset-0 rounded-full border-2 border-current animate-ping opacity-40 motion-reduce:hidden" /> : null}
      <Icon name={icon} fallback="Wrench" className={cn("relative size-3.5 transition-[scale] duration-250 group-hover/step:scale-120 motion-reduce:transition-none", SPRING)} />
    </span>
  );
}
