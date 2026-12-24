// Peek: a thread's last reply and a reply box, beside the sidebar, without leaving the thread on
// screen. Opened from a row's eye button or with Space; it glides along when another row opens it.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  Markdown,
  ThreadTitle,
  experimental_showErrorToast as showErrorToast,
  useSdk,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { usePortalScopeProps } from "@/lib/portal-scope";
import { cn } from "@/lib/utils";
import { StepText } from "./hover-card";
import { useStep } from "./live-step";

const GAP_PX = 8;
const WIDTH_PX = 400;
/** How long the send button shows its check. */
const SENT_MS = 1600;
/** Unsent replies by thread, so closing or moving the card never loses one. */
const drafts = new Map<string, string>();

export function Peek({
  thread,
  place,
  tile,
  pullRequests,
  anchor,
  scroller,
  onNavigate,
  onClose,
}: {
  thread: PluginSidebarThread;
  /** The project or repo, and the branch. */
  place: string;
  /** What it is doing now, while it runs. */
  tile: ReactNode;
  pullRequests: ReactNode;
  /** The row it belongs to. */
  anchor: HTMLElement;
  scroller: HTMLElement;
  onNavigate: () => void;
  onClose: () => void;
}) {
  const sdk = useSdk();
  const card = useRef<HTMLDivElement>(null);
  const needsYou = thread.hasPendingInteraction || thread.indicator === "waiting-for-input";
  const running = thread.status === "active" || thread.status === "starting";
  const step = useStep(running ? thread.id : null);

  // Read again when the thread's turn ends; the last answer stays up meanwhile.
  const [reply, setReply] = useState<{ threadId: string; text: string | null; failed?: boolean } | null>(null);
  useEffect(() => {
    let live = true;
    sdk.threads.output({ threadId: thread.id }).then(
      ({ output }) => live && setReply({ threadId: thread.id, text: output }),
      () => live && setReply({ threadId: thread.id, text: null, failed: true }),
    );
    return () => {
      live = false;
    };
  }, [sdk, thread.id, thread.status, thread.latestAttentionAt]);
  const shown = reply?.threadId === thread.id ? reply : null;

  // Beside the row, moved up as far as the card's height needs to stay on screen.
  useLayoutEffect(() => {
    const element = card.current;
    if (!element) return;
    const place = () => {
      const row = anchor.getBoundingClientRect();
      const left = Math.min(scroller.getBoundingClientRect().right + GAP_PX, window.innerWidth - WIDTH_PX - GAP_PX);
      const top = Math.max(GAP_PX, Math.min(row.top, window.innerHeight - element.offsetHeight - GAP_PX));
      element.style.transform = `translate(${left}px, ${top}px)`;
    };
    place();
    const sizes = new ResizeObserver(place);
    sizes.observe(element);
    window.addEventListener("resize", place);
    return () => {
      sizes.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [anchor, scroller]);

  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const press = (event: PointerEvent) => {
      const target = event.target as Element;
      if (!card.current?.contains(target) && !target.closest("[data-peek-button]")) close.current();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") close.current();
    };
    window.addEventListener("pointerdown", press);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", press);
      window.removeEventListener("keydown", key);
    };
  }, []);

  return createPortal(
    <div
      {...usePortalScopeProps()}
      ref={card}
      role="dialog"
      aria-label={`Peek at ${thread.displayTitle}`}
      style={{ width: WIDTH_PX }}
      className="fixed top-0 left-0 z-50 max-w-[calc(100vw-16px)] transition-transform duration-200 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none"
    >
      <div className="flex max-h-[min(34rem,calc(100vh-16px))] origin-top-left flex-col overflow-hidden rounded-2xl border border-border bg-popover text-popover-foreground shadow-xl [--ground:var(--popover)] animate-in fade-in zoom-in-90 slide-in-from-left-4 duration-300 ease-[cubic-bezier(0.34,1.4,0.64,1)] motion-reduce:duration-150 motion-reduce:[--tw-enter-scale:1] motion-reduce:[--tw-enter-translate-x:0]">
        <header className="flex items-center gap-3 border-b border-border px-4 py-3 [--orb:40px]">
          {tile}
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-[13px] leading-5 font-medium">
              <ThreadTitle threadId={thread.id} />
            </h2>
            <p className="truncate text-xs leading-4 text-muted-foreground">{place}</p>
          </div>
          <a
            href={thread.href}
            onClick={() => {
              onNavigate();
              onClose();
            }}
            className="rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors duration-150 hover:bg-state-hover hover:text-foreground"
          >
            Open
          </a>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="rounded-md p-1 text-muted-foreground transition-colors duration-150 hover:bg-state-hover hover:text-foreground"
          >
            <Icon name="X" className="size-4" aria-hidden />
          </button>
        </header>
        <div key={thread.id} className="min-h-0 flex-1 overflow-y-auto animate-in fade-in duration-200">
          {running && step ? (
            // The orb above already turns.
            <p className="mx-4 mt-3 truncate rounded-lg bg-sky-500/10 px-2.5 py-1.5 text-xs leading-4 text-sky-500">
              <StepText step={step} />
            </p>
          ) : null}
          <div className="px-4 py-3 text-[13px] leading-5">
            {shown === null ? (
              <div className="flex animate-pulse flex-col gap-2 py-1 motion-reduce:animate-none" aria-label="Loading the last reply">
                {["w-11/12", "w-full", "w-3/5"].map((width) => (
                  <span key={width} className={cn("h-3 rounded bg-state-hover", width)} />
                ))}
              </div>
            ) : shown.text ? (
              <Markdown content={shown.text} />
            ) : (
              <p className="text-muted-foreground">
                {shown.failed ? "Couldn't load the last reply." : running ? "No reply yet. It is still working." : "No reply yet."}
              </p>
            )}
          </div>
          {pullRequests}
        </div>
        {needsYou ? (
          <a
            href={thread.href}
            onClick={() => {
              onNavigate();
              onClose();
            }}
            className="flex items-center gap-2 border-t border-border px-3 py-2.5 text-[13px] font-medium text-warning-text transition-colors duration-150 hover:bg-state-hover"
          >
            <Icon name="CircleQuestion" className="size-4" aria-hidden />
            It is waiting for your answer. Open it to respond.
            <Icon name="ArrowRight" className="ml-auto size-4" aria-hidden />
          </a>
        ) : (
          <ReplyBox
            key={thread.id}
            threadId={thread.id}
            running={running}
            send={(text) =>
              // Behind a running turn, never into it.
              sdk.threads.send({
                threadId: thread.id,
                mode: "queue-if-active",
                input: [{ type: "text", text, mentions: [] }],
              })
            }
          />
        )}
      </div>
    </div>,
    document.body,
  );
}

function ReplyBox({ threadId, running, send }: { threadId: string; running: boolean; send: (text: string) => Promise<unknown> }) {
  const [text, setText] = useState(drafts.get(threadId) ?? "");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => field.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    if (state !== "sent") return;
    const timer = setTimeout(() => setState("idle"), SENT_MS);
    return () => clearTimeout(timer);
  }, [state]);
  const change = (next: string) => {
    setText(next);
    if (next) drafts.set(threadId, next);
    else drafts.delete(threadId);
  };
  const submit = async () => {
    const message = text.trim();
    if (!message || state === "sending") return;
    setState("sending");
    try {
      await send(message);
      change("");
      setState("sent");
    } catch (error) {
      setState("idle");
      showErrorToast({ error, fallbackMessage: "Couldn't send the reply" });
    }
  };
  return (
    <div className="flex items-end gap-2 border-t border-border p-2">
      <textarea
        ref={field}
        value={text}
        rows={1}
        readOnly={state === "sending"}
        onChange={(event) => change(event.target.value)}
        onKeyDown={(event) => {
          // Enter also confirms an input method's composition; that one is not a send.
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          void submit();
        }}
        aria-label="Reply"
        placeholder={running ? "Queue a reply for when it finishes" : "Reply"}
        className="max-h-40 min-h-8 flex-1 resize-none rounded-lg border border-transparent bg-state-hover/60 px-2.5 py-1.5 text-[13px] leading-5 outline-none transition-colors duration-150 [field-sizing:content] placeholder:text-muted-foreground focus:border-border"
      />
      <button
        type="button"
        aria-label={state === "sent" ? "Sent" : running ? "Queue reply" : "Send reply"}
        disabled={state !== "sent" && !text.trim()}
        onClick={() => void submit()}
        className={cn(
          "flex size-8 shrink-0 items-center justify-center rounded-lg transition-[background-color,color,transform,opacity] duration-150 active:scale-90 disabled:opacity-40",
          state === "sent" ? "bg-success-foreground text-background" : "bg-primary text-primary-foreground",
        )}
      >
        <Icon
          key={state}
          name={state === "sent" ? "Check" : state === "sending" ? "Spinner" : "ArrowUp"}
          className={cn("size-4", state === "sending" ? "animate-spin motion-reduce:animate-none" : "animate-in fade-in zoom-in-50 duration-200")}
          aria-hidden
        />
      </button>
      <span role="status" className="sr-only">
        {state === "sent" ? (running ? "Reply queued" : "Reply sent") : ""}
      </span>
    </div>
  );
}
