// A subagent's report, its prompt and the files it changed, each taken apart so you see at a glance
// what is in there: what it comes down to, a tile for each part that jumps to it, then the parts.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Markdown, experimental_copyToClipboard as copyToClipboard } from "@get-bb/plugin-sdk/app";
import {
  asTyped,
  blocksOf,
  imagesNamedIn,
  sectionsOf,
  withTags,
  type ChangedFile,
  type DocItem,
  type DocTopic,
  type DocVerdict,
  type SubagentStep,
} from "./organize";
import { Aura, rise } from "./hover-card";
import { SPRING } from "./motion";
import { LineCounts, StepContent, useSeen } from "./step-content";
import { REDUCED_MOTION_QUERY } from "@/components/ui/hooks/use-media-query";
import { Icon } from "@/components/ui/icon";
import { cn, formatHomePathForDisplay } from "@/lib/utils";

interface Look {
  icon: string;
  colour: string;
}
/** Files and images look as they do among the steps; what is yours to decide, like a thread that needs you. */
const LOOKS: Record<DocTopic, Look> = {
  lead: { icon: "Star", colour: "text-sky-600 dark:text-sky-500" },
  tasks: { icon: "ListTodo", colour: "text-blue-600 dark:text-blue-500" },
  decide: { icon: "CircleQuestion", colour: "text-warning-text" },
  checks: { icon: "CircleCheck", colour: "text-success-foreground" },
  files: { icon: "EditFile", colour: "text-violet-600 dark:text-violet-500" },
  images: { icon: "Eye", colour: "text-lime-600" },
  names: { icon: "Code", colour: "text-pink-600 dark:text-pink-500" },
  rules: { icon: "SecurityCheck", colour: "text-fuchsia-600 dark:text-fuchsia-500" },
  answer: { icon: "Sent", colour: "text-sky-600 dark:text-sky-500" },
  notes: { icon: "Info", colour: "text-teal-600" },
  speed: { icon: "Clock", colour: "text-cyan-600" },
  other: { icon: "Layers", colour: "text-indigo-500" },
};
const VERDICTS: readonly { id: DocVerdict; label: string; icon: string; colour: string }[] = [
  { id: "done", label: "done", icon: "Check", colour: "text-success-foreground" },
  { id: "partly", label: "partly", icon: "Minus", colour: "text-warning-text" },
  { id: "not", label: "not done", icon: "X", colour: "text-destructive-text" },
];
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;
const itemsOf = (body: string) => blocksOf(body).flatMap((block) => (block.kind === "list" ? block.items : []));
const tally = (items: readonly DocItem[]) => VERDICTS.map((verdict) => ({ ...verdict, n: items.filter((item) => item.verdict === verdict.id).length })).filter(({ n }) => n > 0);

/** What a part holds, in a few words. */
function factOf(body: string, images: number): string {
  if (images > 0) return plural(images, "image");
  const items = itemsOf(body);
  const verdicts = tally(items);
  if (verdicts.length > 0) return verdicts.map(({ n, label }) => `${n} ${label}`).join(", ");
  if (items.length > 0) return plural(items.length, "point");
  const rows = body.split("\n").filter((line) => line.startsWith("|")).length - 2;
  return rows > 0 ? plural(rows, "row") : plural(body.split(/\s+/).filter(Boolean).length, "word");
}

/** `asIs`: a prompt, which was typed as text and not as Markdown. */
export function Doc({ text, asIs = false, threadId, subagentId, steps }: { text: string; asIs?: boolean; threadId: string; subagentId: string; steps: readonly SubagentStep[] }) {
  const sections = sectionsOf(text);
  const lead = sections[0]?.topic === "lead" ? sections[0] : null;
  const rest = lead ? sections.slice(1) : sections;
  const shots = rest.some((section) => section.topic === "images");
  const verdicts = asIs ? [] : tally(sections.flatMap((section) => itemsOf(section.body)));
  return (
    <div className="flex flex-col gap-3">
      <Lead title={lead?.title ?? (asIs ? "The job" : "In short")} action={<CopyButton text={text} what={asIs ? "prompt" : "report"} />}>
        {lead?.body ? <Body text={lead.body} asIs={asIs} colour={LOOKS.lead.colour} /> : null}
        <Bar parts={verdicts} />
      </Lead>
      <Pieces
        pieces={rest.map(({ title, topic, body }) => {
          const images = !asIs && (topic === "images" || !shots) ? imagesNamedIn(body, steps) : [];
          const [, number, name] = /^(\d{1,2})[.)]\s+(.+)$/.exec(title!) ?? [];
          return {
            look: LOOKS[topic],
            title: name ?? title!,
            number,
            fact: factOf(body, images.length),
            loud: topic === "decide",
            body: (
              <>
                <Body text={body} asIs={asIs} colour={LOOKS[topic].colour} />
                {images.length > 0 ? (
                  <ul aria-label="Images" className="-mx-4 flex gap-3 overflow-x-auto px-4 py-1 @lg:-mx-6 @lg:px-6">
                    {images.map((image) => (
                      <li key={image.id} className="flex w-64 shrink-0 flex-col gap-1.5">
                        <StepContent bare threadId={threadId} subagentId={subagentId} step={image} />
                        <span className="truncate font-mono text-[11px] text-muted-foreground">{image.text}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </>
            ),
          };
        })}
      />
    </div>
  );
}

/** The files the subagent edited, with all it did to each. */
export function FileChanges({ files, threadId, subagentId }: { files: readonly ChangedFile[]; threadId: string; subagentId: string }) {
  const sum = (key: "added" | "removed") => files.reduce((total, file) => total + file[key], 0);
  const [added, removed] = [sum("added"), sum("removed")];
  return (
    <div className="flex flex-col gap-3">
      <Lead title={`${plural(files.length, "file")} changed`} look={LOOKS.files}>
        <Bar
          parts={[
            { id: "added", n: added, label: added === 1 ? "line in" : "lines in", colour: "text-success-foreground" },
            { id: "removed", n: removed, label: removed === 1 ? "line out" : "lines out", colour: "text-destructive-text" },
          ]}
        />
        <p className="text-xs leading-4 text-muted-foreground">Made with its edit tools. What its shell commands wrote has no diff to show.</p>
      </Lead>
      <Pieces
        pieces={files.map(({ path, edits, ...lines }) => {
          const cut = path.lastIndexOf("/");
          const folder = formatHomePathForDisplay(path.slice(0, Math.max(0, cut)));
          return {
            look: LOOKS.files,
            title: path.slice(cut + 1),
            folder,
            fact: (
              <>
                <LineCounts {...lines} />
                {edits.length > 1 ? <span className="ml-2">{plural(edits.length, "edit")}</span> : null}
              </>
            ),
            body: edits.map((edit) => <StepContent key={edit.id} bare threadId={threadId} subagentId={subagentId} step={edit} />),
          };
        })}
      />
    </div>
  );
}

/** The first card: what it all comes down to. */
function Lead({ title, look = LOOKS.lead, action, children }: { title: string; look?: Look; action?: ReactNode; children?: ReactNode }) {
  return (
    <section data-seen="" className="group/part relative overflow-hidden rounded-2xl border border-border bg-card px-4 py-4 @lg:px-6 @lg:py-5">
      <Aura className={look.colour} />
      <div className="relative flex flex-col gap-3">
        <div className="flex items-start gap-3">
          <Badge look={look} />
          <h3 className="min-w-0 flex-1 self-center text-base leading-6 font-semibold tracking-tight text-balance @lg:text-lg">{title}</h3>
          {action}
        </div>
        {children}
      </div>
    </section>
  );
}

interface Piece {
  look: Look;
  title: string;
  /** Its number, when the headings count. */
  number?: string;
  folder?: string;
  fact: ReactNode;
  /** It waits for you. */
  loud?: boolean;
  body: ReactNode;
}
/** The parts, and over them a tile for each. */
function Pieces({ pieces }: { pieces: readonly Piece[] }) {
  const id = useId();
  /** `times` tells one pick from the next, so the same part can light up again. */
  const [picked, setPicked] = useState({ at: -1, times: 0 });
  const holding = useRef<AbortController>(null);
  useEffect(() => () => holding.current?.abort(), []);
  const go = (at: number) => {
    const part = document.getElementById(`${id}-${at}`)!;
    const scroll = () => part.scrollIntoView({ block: "start", behavior: window.matchMedia(REDUCED_MOTION_QUERY).matches ? "auto" : "smooth" });
    scroll();
    // Diffs and images on the way load and change height: it stays the target until you move yourself.
    holding.current?.abort();
    const { signal } = (holding.current = new AbortController());
    const watch = new ResizeObserver(scroll);
    watch.observe(part.parentElement!);
    signal.addEventListener("abort", () => watch.disconnect());
    for (const move of ["wheel", "touchmove", "pointerdown", "keydown"]) window.addEventListener(move, () => holding.current?.abort(), { signal, passive: true, capture: true });
    part.focus({ preventScroll: true });
    setPicked({ at, times: picked.times + 1 });
  };
  return (
    <>
      {pieces.length > 1 ? (
        <nav aria-label="What is inside">
          {/* The last row's tiles grow to fill it. */}
          <ul className="flex flex-wrap gap-2">
            {pieces.map(({ look, title, number, folder, fact, loud }, i) => (
              <li key={i} {...rise(Math.min(i, 12))} className={cn("flex min-w-0 grow basis-[calc(50%-4px)] @lg:basis-[calc((100%-16px)/3)]", rise(0).className)}>
                <button
                  type="button"
                  onClick={() => go(i)}
                  className={cn(
                    "group/tile relative flex w-full min-w-0 cursor-pointer flex-col items-start overflow-hidden rounded-2xl p-3.5 text-left transition-[translate,scale] duration-250 hover:-translate-y-1 active:scale-96 focus-visible:outline-2 focus-visible:outline-ring motion-reduce:transition-none",
                    SPRING,
                  )}
                >
                  <span aria-hidden className={cn("absolute inset-0 bg-current opacity-10 transition-opacity duration-200 group-hover/tile:opacity-18", look.colour)} />
                  {loud ? <span aria-hidden className={cn("absolute inset-0 rounded-2xl border-[1.5px] border-current opacity-60", look.colour)} /> : null}
                  <Icon
                    name={look.icon}
                    fallback="FileText"
                    aria-hidden
                    className={cn("absolute -right-3 -bottom-4 size-18 -rotate-12 opacity-12 transition-[rotate,scale] duration-500 group-hover/tile:rotate-0 group-hover/tile:scale-115 motion-reduce:transition-none", SPRING, look.colour)}
                  />
                  <Icon name={look.icon} fallback="FileText" aria-hidden className={cn("relative size-5 group-hover/tile:animate-[tl-hello_600ms_ease-in-out] motion-reduce:animate-none", look.colour)} />
                  <span className="relative mt-2.5 line-clamp-2 max-w-full text-[13px] leading-[1.35] font-medium wrap-anywhere">
                    {number ? `${number}. ` : null}
                    {title}
                  </span>
                  {folder ? <span className="relative mt-0.5 max-w-full truncate text-[11px] leading-4 text-muted-foreground">{folder.split("/").slice(-2).join("/")}</span> : null}
                  <span className="relative mt-auto pt-1 text-xs leading-4 text-muted-foreground tabular-nums">{fact}</span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}
      {pieces.map((piece, i) => (
        <PieceCard key={i} id={`${id}-${i}`} index={i} piece={piece} flash={picked.at === i ? picked.times : 0} />
      ))}
    </>
  );
}

function PieceCard({ id, index, piece: { look, title, number, folder, fact, loud, body }, flash }: { id: string; index: number; piece: Piece; flash: number }) {
  const card = useRef<HTMLElement>(null);
  const seen = useSeen(card);
  const arrive = rise(Math.min(index + 2, 8));
  return (
    <section
      ref={card}
      id={id}
      data-seen={seen ? "" : undefined}
      tabIndex={-1}
      aria-labelledby={`${id}-title`}
      style={arrive.style}
      // Under the bar that sticks over it.
      className={cn("group/part relative scroll-mt-20 rounded-2xl border border-border bg-card px-4 py-4 outline-none @lg:px-6 @lg:py-5", loud && "overflow-hidden border-warning-text/45", arrive.className)}
    >
      {loud ? <Aura className={look.colour} /> : null}
      {flash > 0 ? (
        <span
          key={flash}
          aria-hidden
          className={cn("pointer-events-none absolute -inset-px rounded-2xl border-2 border-current animate-out fade-out duration-1500 delay-500 [--tw-animation-fill-mode:both]", look.colour)}
        />
      ) : null}
      <header className="relative flex flex-wrap items-center gap-x-3 gap-y-1">
        <Badge look={look} number={number} />
        <div className="min-w-0 flex-1 basis-40">
          <h3 id={`${id}-title`} className="text-[15px] leading-5 font-semibold tracking-tight wrap-anywhere">
            {title}
          </h3>
          {folder ? (
            <p className="mt-0.5 truncate font-mono text-[11px] leading-4 text-muted-foreground" title={folder}>
              {folder}
            </p>
          ) : null}
        </div>
        {/* Under the title when both don't fit on a line. */}
        <span className="ml-12 shrink-0 text-xs text-muted-foreground tabular-nums @lg:ml-0">{fact}</span>
      </header>
      <div className="relative mt-3.5 flex flex-col gap-3">{body}</div>
    </section>
  );
}

/** Pops in once its part has been on screen; the parts below wait their turn. */
const POP =
  "animate-[tl-pop_520ms_cubic-bezier(0.22,1,0.36,1)_both] [animation-play-state:paused] group-data-seen/part:[animation-play-state:running] motion-reduce:animate-none";

/** What a part is about. */
function Badge({ look, number }: { look: Look; number?: string }) {
  return (
    <span aria-hidden className={cn("relative flex size-9 shrink-0 items-center justify-center rounded-xl", look.colour)}>
      <span className="absolute inset-0 rounded-xl bg-current opacity-14" />
      <span className={cn("relative flex", POP)}>
        {number ? <span className="text-sm font-semibold tabular-nums">{number}</span> : <Icon name={look.icon} fallback="FileText" className="size-5" />}
      </span>
    </span>
  );
}

function Body({ text, asIs, colour }: { text: string; asIs: boolean; colour: string }) {
  const shown = asIs ? asTyped : withTags;
  return blocksOf(text).map((block, i) =>
    block.kind === "text" ? (
      <Markdown key={i} content={shown(block.text)} className="text-[13px]" />
    ) : (
      <ul key={i} className="-mx-2 flex flex-col">
        {block.items.map((item, j) => (
          <li key={j} className="group/item flex gap-3 rounded-xl px-2 py-1.5 transition-colors duration-150 hover:bg-state-hover/60">
            <Mark item={asIs ? { ...item, verdict: null } : item} colour={colour} at={j} />
            <div className="min-w-0 flex-1 pt-0.5">
              <Markdown content={shown(item.text)} className="text-[13px]" />
            </div>
          </li>
        ))}
      </ul>
    ),
  );
}

/** An item's number, dot or how it went. */
function Mark({ item: { number, verdict }, colour, at }: { item: DocItem; colour: string; at: number }) {
  const went = VERDICTS.find(({ id }) => id === verdict);
  return (
    <span
      style={{ animationDelay: `${120 + Math.min(at, 14) * 45}ms` }}
      className={cn("relative flex size-6 shrink-0 items-center justify-center rounded-full transition-[scale] duration-250 group-hover/item:scale-112 motion-reduce:transition-none", SPRING, POP, went?.colour ?? colour)}
    >
      {number || went ? <span aria-hidden className="absolute inset-0 rounded-full bg-current opacity-14" /> : <span aria-hidden className="size-1.5 rounded-full bg-current" />}
      {number ? <span className="relative text-[11px] font-semibold tabular-nums">{number}</span> : null}
      {went ? (
        number ? (
          <span className="absolute -right-1 -bottom-1 flex size-3.5 items-center justify-center rounded-full bg-current">
            <Icon name={went.icon} aria-hidden className="size-2.5 text-card" />
          </span>
        ) : (
          <Icon name={went.icon} aria-hidden className="relative size-3.5" />
        )
      ) : null}
      {went ? <span className="sr-only">{went.label}</span> : null}
    </span>
  );
}

/** How much of each, as one bar that fills, and in words. */
function Bar({ parts }: { parts: readonly { id: string; n: number; label: string; colour: string }[] }) {
  const shown = parts.filter(({ n }) => n > 0);
  if (shown.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <div aria-hidden className="flex h-2 origin-left gap-0.5 animate-[tl-fill_900ms_cubic-bezier(0.22,1,0.36,1)_both] motion-reduce:animate-none">
        {shown.map(({ id, n, colour }) => (
          <span key={id} style={{ flexGrow: n }} className={cn("min-w-2 rounded-full bg-current", colour)} />
        ))}
      </div>
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs leading-4 text-muted-foreground tabular-nums">
        {shown.map(({ id, n, label, colour }) => (
          <span key={id} className="flex items-center gap-1.5">
            <span aria-hidden className={cn("size-2 rounded-full bg-current", colour)} />
            <span>
              <span className="font-semibold text-foreground">{n.toLocaleString("en")}</span> {label}
            </span>
          </span>
        ))}
      </p>
    </div>
  );
}

function CopyButton({ text, what }: { text: string; what: string }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  useEffect(() => {
    if (copied === null) return;
    const timer = setTimeout(() => setCopied(null), 1_800);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      onClick={() => void copyToClipboard({ text }).then(setCopied)}
      className="relative flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-state-hover px-3 py-1.5 text-xs leading-4 font-medium transition-[background-color,scale] duration-150 hover:bg-state-active active:scale-94"
    >
      <Icon
        key={String(copied)}
        name={copied === null ? "Copy" : copied ? "Check" : "X"}
        aria-hidden
        className={cn("size-3.5", copied !== null && "animate-[tl-pop_360ms_cubic-bezier(0.22,1,0.36,1)_both] motion-reduce:animate-none", copied === true && "text-success-foreground", copied === false && "text-destructive-text")}
      />
      <span role="status">{copied === null ? <>Copy<span className="sr-only"> the {what}</span></> : copied ? "Copied" : "Couldn't copy"}</span>
    </button>
  );
}
