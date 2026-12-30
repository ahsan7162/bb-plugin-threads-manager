// The cards that open beside the list on hover: their shared shell, and the one about a thread's
// agent. A card grows out of what it belongs to and its lines arrive one after another.
import { useRef, useState, type ReactNode } from "react";
import * as HoverCard from "@radix-ui/react-hover-card";
import { experimental_useProviders as useProviders, experimental_useRpcQuery as useRpcQuery, type PluginRpcResult } from "@get-bb/plugin-sdk/app";
import { rpcContract } from "./contract";
import { useStep } from "./live-step";
import { SPRING } from "./motion";
import { Icon } from "@/components/ui/icon";
import { usePortalScopeProps } from "@/lib/portal-scope";
import { cn } from "@/lib/utils";

/** From a row's edge to the card: past the list's own padding. */
const GAP_PX = 16;

export function BesideCard({
  trigger,
  disabled = false,
  under = false,
  closeDelay = 220,
  onOpen,
  className,
  children,
}: {
  /** One element that takes a ref. */
  trigger: ReactNode;
  disabled?: boolean;
  /** Opens below the trigger, for rows that fill a page and have no room beside them. */
  under?: boolean;
  /** How long the pointer may take over the row to the card; more when the card has things to click. */
  closeDelay?: number;
  onOpen?: (open: boolean) => void;
  className?: string;
  children: ReactNode;
}) {
  const anchor = useRef<HTMLAnchorElement>(null);
  const [open, setOpen] = useState(false);
  /** Null where there is no row: the card then opens under what it belongs to. */
  const [offset, setOffset] = useState<number | null>(null);
  // Radix doesn't report the close of a card it already sees as closed, so it would come back later.
  if (disabled && open) setOpen(false);
  return (
    <HoverCard.Root
      open={open}
      openDelay={300}
      closeDelay={closeDelay}
      onOpenChange={(next) => {
        if (next && disabled) return;
        const from = anchor.current;
        const row = under ? null : from?.closest("[data-row], [data-glow]");
        if (next && from) setOffset(row ? row.getBoundingClientRect().right - from.getBoundingClientRect().right + GAP_PX : null);
        setOpen(next);
        onOpen?.(next);
      }}
    >
      <HoverCard.Trigger asChild ref={anchor}>
        {trigger}
      </HoverCard.Trigger>
      <HoverCard.Portal>
        <HoverCard.Content
          {...usePortalScopeProps()}
          side={offset === null ? "bottom" : "right"}
          align="start"
          alignOffset={-12}
          sideOffset={offset ?? 8}
          collisionPadding={8}
          className={cn(
            "z-50 origin-(--radix-hover-card-content-transform-origin) overflow-hidden rounded-2xl border border-border bg-popover text-popover-foreground shadow-xl [--ground:var(--popover)]",
            "animate-in fade-in zoom-in-85 slide-in-from-left-4 duration-300 ease-[cubic-bezier(0.34,1.4,0.64,1)] data-[state=closed]:animate-out data-[state=closed]:fade-out data-[state=closed]:zoom-out-95 data-[state=closed]:duration-120 data-[state=closed]:ease-in",
            "motion-reduce:duration-150 motion-reduce:[--tw-enter-scale:1] motion-reduce:[--tw-enter-translate-x:0] motion-reduce:[--tw-exit-scale:1]",
            className,
          )}
        >
          {children}
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard.Root>
  );
}

/** A card's lines rise in turn; `at` is the line's place. */
export const rise = (at: number) => ({
  className: "animate-[tl-rise_380ms_cubic-bezier(0.22,1,0.36,1)_both] motion-reduce:animate-none",
  style: { animationDelay: `${60 + at * 45}ms` },
});

/** A soft light in the corner, in the colour of the state. */
export function Aura({ className }: { className: string }) {
  return (
    <span aria-hidden className={cn("pointer-events-none absolute inset-0", className)}>
      <span className="absolute inset-0 bg-[radial-gradient(130%_90%_at_0%_0%,currentColor,transparent_70%)] opacity-14" />
    </span>
  );
}

/** A tile's tint and its big faint icon, which straightens up under the pointer. The tile is a `group/tile relative overflow-hidden`; `ring` marks it. */
export function TileGround({ icon, colour, ring = false, lit = false }: { icon: string; colour: string; ring?: boolean; lit?: boolean }) {
  return (
    <>
      <span aria-hidden className={cn("absolute inset-0 bg-current transition-opacity duration-200", lit ? "opacity-20" : "opacity-10 group-hover/tile:opacity-18", colour)} />
      {ring ? <span aria-hidden className={cn("absolute inset-0 rounded-2xl border-[1.5px] border-current opacity-60", colour)} /> : null}
      <Icon
        name={icon}
        fallback="FileText"
        aria-hidden
        className={cn("absolute -right-3 -bottom-4 size-18 -rotate-12 opacity-12 transition-[rotate,scale] duration-500 group-hover/tile:rotate-0 group-hover/tile:scale-115 motion-reduce:transition-none", SPRING, colour)}
      />
    </>
  );
}

/** What a thread or subagent runs on. The model and its effort are read only when the card opens. */
export function AgentCard({
  providerId,
  threadId,
  subagentId,
  trigger,
  disabled,
  under,
  about,
}: {
  providerId: string;
  threadId: string;
  /** For a subagent: its model comes from its own transcript, not the thread's settings. */
  subagentId?: string;
  trigger: ReactNode;
  disabled?: boolean;
  under?: boolean;
  about: { orb: ReactNode; title: string; colour: string; state: ReactNode; place: string | null; running: boolean };
}) {
  const [open, setOpen] = useState(false);
  const query = useRpcQuery({
    contract: rpcContract,
    method: "modelInfo",
    input: subagentId === undefined ? { threadId, providerId } : { threadId, providerId, subagentId },
    enabled: open,
  });
  const info = query.data;
  return (
    <BesideCard
      trigger={trigger}
      disabled={disabled}
      under={under}
      onOpen={(next) => {
        setOpen(next);
        // A thread can switch model between turns; read it again on each hover.
        if (next && info !== undefined) void query.refetch();
      }}
      className="w-76"
    >
      <div className="relative">
        <Aura className={about.colour} />
        <div className="relative flex items-center gap-4 px-4 pt-4 pb-3.5 [--orb:56px]">
          {about.orb}
          <div {...rise(0)} className={cn("min-w-0 flex-1", rise(0).className)}>
            <p className="line-clamp-3 text-sm leading-5 font-medium text-balance">{about.title}</p>
            <p className={cn("mt-1 text-xs leading-4 tabular-nums", about.colour)}>{about.state}</p>
          </div>
        </div>
        {about.running ? <NowDoing threadId={threadId} /> : null}
      </div>
      <div style={rise(1).style} className={cn("border-t border-border px-4 py-3.5", rise(1).className)}>
        <ModelFacts providerId={providerId} info={info} />
      </div>
      {about.place ? (
        <p style={rise(2).style} className={cn("flex items-center gap-2 border-t border-border px-4 py-2.5 text-xs leading-4 text-muted-foreground", rise(2).className)}>
          <Icon name="Folder" className="size-3.5 shrink-0" aria-hidden />
          <span className="truncate">{about.place}</span>
        </p>
      ) : null}
    </BesideCard>
  );
}

/** What it runs on and how hard it thinks; undefined `info` is still loading. */
export function ModelFacts({ providerId, info }: { providerId: string; info: PluginRpcResult<(typeof rpcContract)["modelInfo"]> | undefined }) {
  const { providers } = useProviders();
  const provider = providers.find((p) => p.id === providerId);
  return (
    <div className="flex items-end gap-4">
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs leading-4 text-muted-foreground">{[provider?.displayName ?? providerId, info?.agentType].filter(Boolean).join(" · ")}</p>
        {info === undefined ? (
          <span className="mt-1.5 block h-4 w-24 animate-pulse rounded bg-state-hover motion-reduce:animate-none" aria-label="Loading model" />
        ) : (
          <p className="mt-0.5 truncate text-base leading-6 font-semibold tracking-tight">{info.modelName ?? info.model ?? "Model not recorded"}</p>
        )}
        {info?.model && info.modelName ? <p className="truncate font-mono text-[11px] leading-4 text-muted-foreground">{info.model}</p> : null}
      </div>
      {info?.reasoningLevel ? <Effort levels={provider?.reasoningLevels ?? []} level={info.reasoningLevel} /> : null}
    </div>
  );
}

function NowDoing({ threadId }: { threadId: string }) {
  const step = useStep(threadId);
  return step ? <NowLine step={step} /> : null;
}

/** What something running is doing now, under its name in a card. */
export function NowLine({ step, className }: { step: string; className?: string }) {
  return (
    <p className={cn("relative mx-4 mb-3.5 truncate rounded-lg bg-sky-500/10 px-2.5 py-1.5 text-xs leading-4 text-sky-500", className)}>
      <StepText step={step} />
    </p>
  );
}

/** A running thread's step. Each new one slides in and a band of light passes over it once. */
export function StepText({ step }: { step: string }) {
  return (
    <span
      key={step}
      // A block, or the slide would do nothing: an inline box can't be moved.
      className="block truncate bg-[linear-gradient(100deg,currentColor_42%,var(--foreground)_50%,currentColor_58%)] bg-size-[260%_100%] bg-clip-text [-webkit-text-fill-color:transparent] animate-[tl-rise_260ms_cubic-bezier(0.22,1,0.36,1)_both,tl-shimmer_1100ms_ease-in-out_200ms_both] motion-reduce:animate-none"
    >
      {step}
    </span>
  );
}

/** How hard it thinks: a bar per level the provider has, filled up to the one in use. */
function Effort({ levels, level }: { levels: readonly { id: string; label: string }[]; level: string }) {
  const steps = levels.filter((l) => l.id !== "none");
  const at = steps.findIndex((l) => l.id === level);
  const label = levels.find((l) => l.id === level)?.label ?? level;
  return (
    <div className="flex shrink-0 flex-col items-end gap-1.5">
      {at === -1 ? null : (
        <span className="flex h-6 items-end gap-1" aria-hidden>
          {steps.map((l, i) => (
            <span
              key={l.id}
              style={{ height: `${30 + (70 * i) / Math.max(steps.length - 1, 1)}%`, animationDelay: `${180 + i * 55}ms` }}
              className={cn(
                "w-1.5 origin-bottom rounded-full animate-[tl-grow_420ms_cubic-bezier(0.34,1.56,0.64,1)_both] motion-reduce:animate-none",
                i <= at ? "bg-foreground" : "bg-foreground/15",
              )}
            />
          ))}
        </span>
      )}
      <span className="text-[11px] leading-4 text-muted-foreground">{label} effort</span>
    </div>
  );
}
