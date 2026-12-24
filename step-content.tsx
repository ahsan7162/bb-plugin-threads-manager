// What a step looked at, changed or printed: an image as a thumbnail, an edit as its diff, a command
// with its output, a tool with what it was given and what it answered. Each is asked for on its own,
// once it is on screen; a folded, closed or filtered-out one never is.
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import {
  experimental_Diff as Diff,
  experimental_ImageLightbox as ImageLightbox,
  experimental_SourceCode as SourceCode,
  experimental_useRpcQuery as useRpcQuery,
} from "@get-bb/plugin-sdk/app";
import { rpcContract } from "./contract";
import { FULL_CAP, layOutCommand, type SubagentStep } from "./organize";
import { formatHomePathForDisplay, cn } from "@/lib/utils";

/** Long enough not to load what only scrolls past, on the way to a step picked on the strip. */
const DWELL_MS = 150;
/** True once the element has stayed on screen, or nearly, for a moment. */
export function useSeen(ref: React.RefObject<HTMLElement | null>): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen || !ref.current) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const watch = new IntersectionObserver(
      (entries) => {
        clearTimeout(timer);
        if (entries[entries.length - 1]!.isIntersecting) timer = setTimeout(() => setSeen(true), DWELL_MS);
      },
      { rootMargin: "120px" },
    );
    watch.observe(ref.current);
    return () => {
      clearTimeout(timer);
      watch.disconnect();
    };
  }, [seen, ref]);
  return seen;
}

const IMAGE_NOTES = {
  missing: "The image is no longer on disk.",
  unsupported: "This kind of image can't be shown here.",
  "too-large": "The image is too large to show here.",
  changed: "The file changed after the subagent looked at it",
};
/** The most of a diff that shows before "Show all". */
const CLIP_PX = 260;
/** As bb's viewer draws it: 18px a line and 8px above and below. */
const diffHeight = (lines: number) => lines * 18 + 16;
/** The file's name over the diff, and "Show all" under a long one. */
const HEAD_PX = 29;
const FOOT_PX = 33;

/** `bare`: outside the list of steps, under something that already names its file. */
export function StepContent({ threadId, subagentId, step, bare = false }: { threadId: string; subagentId: string; step: SubagentStep; bare?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const seen = useSeen(box);
  // bb reads every enabled query again when its window gets the focus: what is loaded stops asking.
  const [loaded, setLoaded] = useState(false);
  const query = useRpcQuery({ contract: rpcContract, method: "stepContent", input: { threadId, subagentId, stepId: step.id }, enabled: seen && !loaded && step.state !== "running" });
  const { data } = query;
  useEffect(() => setLoaded(data !== undefined), [data]);
  // Its room is kept from the start, so what is below doesn't jump when it comes.
  const diff = diffHeight((step.lines?.added ?? 0) + (step.lines?.removed ?? 0));
  const room = step.kind === "image" ? 176 : step.kind === "command" || step.kind === "tool" ? 56 : (bare ? 0 : HEAD_PX) + (diff > CLIP_PX ? CLIP_PX + FOOT_PX : diff);
  let content: ReactNode;
  if (data === undefined) {
    content = query.error ? (
      <Note>
        Couldn't load it.{" "}
        <button type="button" className="cursor-pointer underline" onClick={() => void query.refetch()}>
          Retry
        </button>
      </Note>
    ) : (
      <span
        role="status"
        aria-label="Loading"
        style={{ height: room }}
        className={cn("block animate-pulse rounded-xl bg-state-hover motion-reduce:animate-none", step.kind === "image" && "w-64")}
      />
    );
  } else if (step.kind === "command") {
    content = data.output ? <Output {...data.output} failed={step.state === "failed"} empty="It printed nothing." /> : null;
  } else if (step.kind === "tool") {
    content = (
      <>
        {data.input.length > 0 ? <Input values={data.input} /> : null}
        {data.output ? <Output {...data.output} failed={step.state === "failed"} empty="It gave nothing back." /> : null}
      </>
    );
  } else if (step.kind === "image") {
    content = data.image?.src ? (
      <Picture src={data.image.src} name={step.text} changed={data.image.note === "changed"} />
    ) : (
      <Note>{IMAGE_NOTES[data.image?.note ?? "missing"]}</Note>
    );
  } else {
    content = data.changes.length > 0 ? data.changes.map((change, i) => <Change key={i} {...change} named={!bare || data.changes.length > 1} />) : <Note>bb stored no diff for this edit.</Note>;
  }
  return (
    <div ref={box} className={cn("relative flex min-w-0 flex-col gap-1.5", !bare && "mt-1 mb-3 ml-9")}>
      {step.kind === "command" ? (
        <>
          {/* A long script scrolls in place, so what it printed stays near. */}
          <div tabIndex={0} role="region" aria-label="Command" className="max-h-72 overflow-auto rounded-xl bg-state-hover">
            <SourceCode content={layOutCommand(step.full ?? step.text)} path="command.sh" overflow="wrap" />
          </div>
          {(step.full?.length ?? 0) > FULL_CAP ? <Note>Only the first {FULL_CAP.toLocaleString("en")} characters of a longer command.</Note> : null}
        </>
      ) : null}
      {step.state === "running" ? null : content}
    </div>
  );
}

const MONO = "px-3.5 py-2.5 font-mono text-[11.5px] leading-5 break-words whitespace-pre-wrap";

/** What a tool was given, a line for each value. */
function Input({ values }: { values: readonly { name: string; value: string }[] }) {
  return (
    <dl tabIndex={0} aria-label="Input" className={cn("grid max-h-72 grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 overflow-auto rounded-xl bg-state-hover px-3.5 py-2.5 text-xs leading-5", ARRIVE)}>
      {values.map(({ name, value }) => (
        <Fragment key={name}>
          <dt className="font-mono text-[11px] text-pink-600 dark:text-pink-500">{name}</dt>
          <dd className={cn("break-words whitespace-pre-wrap", /^[[{]/.test(value) && "font-mono text-[11px]")}>{value}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

function Output({ text, cut, exitCode, failed, empty }: { text: string; cut: boolean; exitCode: number | null; failed: boolean; empty: string }) {
  const box = useRef<HTMLPreElement>(null);
  // What went wrong is at the end.
  useEffect(() => {
    if (failed && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [failed]);
  return (
    <>
      {cut ? <Note>Only the end of a long output.</Note> : null}
      {text ? (
        <pre ref={box} tabIndex={0} aria-label="Output" className={cn(MONO, "max-h-72 overflow-auto rounded-xl bg-card text-foreground/80 ring-1 ring-border", failed && "ring-destructive-text/40", ARRIVE)}>
          {text}
        </pre>
      ) : (
        <Note>{empty}</Note>
      )}
      {exitCode !== null && exitCode !== 0 ? <p className="text-[11px] leading-4 text-destructive-text">Ended with exit code {exitCode}</p> : null}
    </>
  );
}

const Note = ({ children }: { children: ReactNode }) => <p className="text-[11px] leading-4 text-muted-foreground">{children}</p>;
const ARRIVE = "animate-in fade-in zoom-in-95 duration-300 ease-out motion-reduce:animate-none";

function Picture({ src, name, changed }: { src: string; name: string; changed: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-label={`Open ${name}`}
        onClick={() => setOpen(true)}
        className={cn("relative flex h-44 max-w-full cursor-zoom-in self-start overflow-hidden rounded-xl bg-state-hover ring-1 ring-border transition-[scale,box-shadow] duration-200 hover:scale-[1.015] hover:shadow-lg active:scale-[0.99] motion-reduce:transition-none", ARRIVE)}
      >
        {/* A tall page shows its top at a size you can read, not all of it as a sliver. */}
        <img src={src} alt={name} className="h-full w-auto max-w-full min-w-64 object-cover object-top" />
        {changed ? (
          <span title={IMAGE_NOTES.changed} className="absolute bottom-1.5 left-1.5 rounded-full bg-background/85 px-2 py-0.5 text-[10px] leading-4 whitespace-nowrap text-muted-foreground">
            Changed since
          </span>
        ) : null}
      </button>
      {open ? <ImageLightbox isOpen imageSrc={src} imageAlt={name} title={name} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/** Lines put in and taken out. */
export function LineCounts({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="font-mono text-[11px] whitespace-nowrap tabular-nums">
      {added > 0 ? <span className="text-success-foreground">+{added.toLocaleString("en")}</span> : null}
      {removed > 0 ? <span className="text-destructive-text"> −{removed.toLocaleString("en")}</span> : null}
    </span>
  );
}

function Change({ path, patch, placed, cut, named }: { path: string; patch: string; placed: boolean; cut: boolean; named: boolean }) {
  const [whole, setWhole] = useState(false);
  const drawn = diffHeight(patch.split("\n").filter((line) => /^[ +-]/.test(line) && !/^(---|\+\+\+) /.test(line)).length);
  const [long, setLong] = useState(drawn > CLIP_PX);
  const body = useRef<HTMLDivElement>(null);
  // The height above is what it should come to; bb's viewer has the last word once it has loaded.
  useEffect(() => {
    const watch = new ResizeObserver(() => setLong((body.current?.offsetHeight ?? 0) > CLIP_PX));
    if (body.current) watch.observe(body.current);
    return () => watch.disconnect();
  }, []);
  return (
    <div className={cn("overflow-hidden rounded-xl bg-card ring-1 ring-border", ARRIVE)}>
      {named ? (
        <p className="truncate border-b border-border px-3 py-1.5 font-mono text-[11px] leading-4 text-muted-foreground" title={path}>
          {formatHomePathForDisplay(path)}
        </p>
      ) : null}
      <div className="relative overflow-hidden" style={{ maxHeight: whole ? undefined : CLIP_PX }}>
        <div ref={body} style={{ minHeight: drawn }}>
          <Diff patch={patch} path={path} showLineNumbers={placed} />
        </div>
        {long && !whole ? <span aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-linear-to-t from-card to-transparent" /> : null}
      </div>
      {long ? (
        <button
          type="button"
          aria-expanded={whole}
          onClick={() => setWhole(!whole)}
          className="w-full cursor-pointer border-t border-border px-3 py-2 text-xs font-medium text-muted-foreground transition-colors duration-150 hover:bg-state-hover hover:text-foreground"
        >
          {whole ? "Show less" : "Show all"}
        </button>
      ) : null}
      {cut ? <p className="border-t border-border px-3 py-1.5 text-[11px] text-muted-foreground">Only the start: this change is too long to show whole.</p> : null}
    </div>
  );
}
