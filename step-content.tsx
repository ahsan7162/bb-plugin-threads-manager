// What a step looked at or changed, under it in the list: an image as a thumbnail, an edit as its
// diff. Each is asked for on its own, once it is on screen; a folded or filtered-out one never is.
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  experimental_Diff as Diff,
  experimental_ImageLightbox as ImageLightbox,
  experimental_useRpcQuery as useRpcQuery,
} from "@get-bb/plugin-sdk/app";
import { rpcContract } from "./contract";
import type { SubagentStep } from "./organize";
import { formatHomePathForDisplay, cn } from "@/lib/utils";

/** Long enough not to load what only scrolls past, on the way to a step picked on the strip. */
const DWELL_MS = 150;
/** True once the element has stayed on screen, or nearly, for a moment. */
function useSeen(ref: React.RefObject<HTMLElement | null>): boolean {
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

export function StepContent({ threadId, subagentId, step }: { threadId: string; subagentId: string; step: SubagentStep }) {
  const box = useRef<HTMLDivElement>(null);
  const seen = useSeen(box);
  // bb reads every enabled query again when its window gets the focus: what is loaded stops asking.
  const [loaded, setLoaded] = useState(false);
  const query = useRpcQuery({ contract: rpcContract, method: "stepContent", input: { threadId, subagentId, stepId: step.id }, enabled: seen && !loaded });
  const { data } = query;
  useEffect(() => setLoaded(data !== undefined), [data]);
  // Its room is kept from the start, so what is below doesn't jump when it comes.
  const diff = diffHeight((step.lines?.added ?? 0) + (step.lines?.removed ?? 0));
  const room = step.kind === "image" ? 176 : HEAD_PX + (diff > CLIP_PX ? CLIP_PX + FOOT_PX : diff);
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
  } else if (step.kind === "image") {
    content = data.image?.src ? (
      <Picture src={data.image.src} name={step.text} changed={data.image.note === "changed"} />
    ) : (
      <Note>{IMAGE_NOTES[data.image?.note ?? "missing"]}</Note>
    );
  } else {
    content = data.changes.length > 0 ? data.changes.map((change, i) => <Change key={i} {...change} />) : <Note>bb stored no diff for this edit.</Note>;
  }
  return (
    <div ref={box} className="relative mt-1 mb-3 ml-9 flex min-w-0 flex-col gap-1.5">
      {content}
    </div>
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

function Change({ path, patch, placed, cut }: { path: string; patch: string; placed: boolean; cut: boolean }) {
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
      <p className="truncate border-b border-border px-3 py-1.5 font-mono text-[11px] leading-4 text-muted-foreground" title={path}>
        {formatHomePathForDisplay(path)}
      </p>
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
