// A row's avatar: who runs the thread (the provider's logo), with its state as a ring around it.
// Each state moves in its own way, and has a mark on the corner where colour alone would say it.
import type { ReactNode } from "react";
import {
  experimental_ProviderIcon as ProviderIcon,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_useProviders as useProviders,
  useSidebarThreadRowStatus,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

type Ring = "orbit" | "twin" | "dashes" | "alarm" | "broken" | "full" | "dots";
export interface StatusLook {
  icon: string;
  className: string;
  label: string;
  /** None: at rest. */
  ring?: Ring;
  /** On the orb's corner: an icon's name, or "?" (bb's icon for it brings its own circle). */
  mark?: string;
}

export const RUNNING: StatusLook = { icon: "Spinner", className: "animate-spin text-sky-500", label: "Running", ring: "orbit" };
export const FAILED: StatusLook = { icon: "CircleX", className: "text-destructive-text", label: "Failed", ring: "broken", mark: "X" };
export const DONE: StatusLook = { icon: "CircleCheck", className: "text-success-foreground/70", label: "Done" };
/** Coloured looks for bb's indicator kinds; bb's own glyph is monochrome. */
export const STATUS_LOOKS: Record<string, StatusLook> = {
  runtime: RUNNING,
  "background-agent": { ...RUNNING, label: "Background agent running" },
  "background-command": { ...RUNNING, label: "Background command running" },
  workflow: { ...RUNNING, className: "animate-spin text-indigo-500", label: "Workflow running", ring: "twin" },
  goal: { icon: "Star", className: "text-warning-text", label: "Working on a goal", ring: "orbit", mark: "Star" },
  "plan-mode": { icon: "ListView", className: "text-violet-500", label: "Planning", ring: "dashes", mark: "ListView" },
  "waiting-for-input": { icon: "CircleQuestion", className: "text-warning-text", label: "Needs you", ring: "alarm", mark: "?" },
  "queued-waiting": { icon: "Clock", className: "text-sky-500", label: "Message queued", ring: "dots", mark: "Clock" },
  "queued-failed": { ...FAILED, label: "Queued message failed" },
  "unread-error": FAILED,
  "unread-success": { ...DONE, className: "text-success-foreground", label: "Finished, not read yet", ring: "full", mark: "Check" },
};
/** An unknown (newer) indicator kind falls back to the thread's own status. */
const lookOf = (thread: PluginSidebarThread): StatusLook =>
  STATUS_LOOKS[thread.indicator] ?? (thread.status === "error" ? FAILED : DONE);

/** A status look's colour alone: its motion belongs to its icon, never to text. */
export const textColourOf = (className: string) =>
  className
    .split(" ")
    .filter((c) => c.startsWith("text-"))
    .join(" ");

/** Dashes are percent of the ring (pathLength 100). The svg turns, not the circle, so the GPU can do it. */
const RINGS: Record<Ring, { dash: string; motion?: string; orb?: string; logo?: string }> = {
  orbit: { dash: "28 72", motion: "animate-[tl-orbit_1.1s_linear_infinite]", logo: "animate-[tl-breathe_2.2s_ease-in-out_infinite]" },
  twin: { dash: "17 33", motion: "animate-[tl-orbit_1.7s_linear_infinite]", logo: "animate-[tl-breathe_2.2s_ease-in-out_infinite]" },
  dashes: { dash: "6 6.5", motion: "animate-[tl-orbit_8s_linear_infinite]" },
  alarm: { dash: "100 0", orb: "animate-[tl-knock_3.6s_ease-in-out_infinite]" },
  broken: { dash: "38 12", orb: "animate-[tl-shake_450ms_ease-in-out]" },
  full: { dash: "100 100" },
  dots: { dash: "0.5 7.8" },
};
const SPARKS = 9;
/** They fly off once, in the colour around them and two more, from the middle of a `relative` box. */
export const Sparks = () =>
  Array.from({ length: SPARKS }, (_, i) => (
    <span
      key={i}
      aria-hidden
      style={{ ["--turn" as string]: `${(360 / SPARKS) * i}deg` }}
      className={cn(
        "absolute top-1/2 left-1/2 -mt-[3px] -ml-[3px] size-1.5 rounded-full bg-current opacity-0 animate-[tl-spark_900ms_cubic-bezier(0.22,1,0.36,1)_150ms] motion-reduce:hidden",
        i % 3 === 0 && "text-warning-text",
        i % 3 === 1 && "text-sky-500",
      )}
    />
  ));

/** `--orb` on a parent sets the size. `burst` plays the finish once: the run ended in front of you. */
export function Orb({ look, mark, burst = false, children }: { look: StatusLook; mark?: ReactNode; burst?: boolean; children: ReactNode }) {
  const ring = look.ring ? RINGS[look.ring] : null;
  const live = look.ring === "orbit" || look.ring === "twin";
  return (
    // Keyed by look, so a new state arrives with its own entrance.
    <span
      key={look.label}
      title={look.label}
      className={cn("relative flex size-(--orb) shrink-0 items-center justify-center motion-reduce:animate-none", textColourOf(look.className), ring?.orb)}
    >
      {look.ring === "alarm" ? (
        <span className="absolute inset-0 rounded-full border-2 border-current animate-[tl-ripple_3.6s_ease-out_infinite] motion-reduce:hidden" aria-hidden />
      ) : null}
      <span className={cn("absolute inset-0 rounded-full", ring ? "bg-current opacity-12" : "bg-state-hover ring-1 ring-border ring-inset")} aria-hidden />
      {ring ? (
        <svg viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="2" className={cn("absolute inset-0 size-full motion-reduce:animate-none", ring.motion)} aria-hidden>
          {live ? <circle cx="16" cy="16" r="15" opacity="0.2" /> : null}
          <circle
            cx="16"
            cy="16"
            r="15"
            pathLength="100"
            strokeDasharray={ring.dash}
            strokeLinecap="round"
            transform="rotate(-90 16 16)"
            className={cn(look.ring === "full" && "animate-[tl-draw_700ms_cubic-bezier(0.22,1,0.36,1)] motion-reduce:animate-none")}
          />
        </svg>
      ) : null}
      {burst ? <Sparks /> : null}
      <span className={cn("relative flex size-1/2 text-foreground motion-reduce:animate-none", ring?.logo)} aria-hidden>
        {/* The nod on hover is on a box of its own: one element plays one animation. */}
        <span className="flex size-full group-hover/row:animate-[tl-hello_550ms_ease-out] motion-reduce:animate-none!">{children}</span>
      </span>
      {mark ?? (look.mark ? <Mark>{look.mark}</Mark> : null)}
      <span className="sr-only">{look.label}</span>
    </span>
  );
}

/** Its outline is cut out of the orb in the colour of the ground, `--ground` when that isn't the sidebar's. */
function Mark({ children }: { children: string }) {
  return (
    <span
      aria-hidden
      className="absolute -right-[6%] -bottom-[6%] flex size-[44%] items-center justify-center rounded-full bg-current shadow-[0_0_0_2px_var(--ground,var(--sidebar))] animate-[tl-pop_420ms_cubic-bezier(0.22,1,0.36,1)_200ms_both] motion-reduce:animate-none"
    >
      {children === "?" ? (
        <span className="text-[calc(var(--orb)*0.32)] leading-none font-bold text-[color:var(--ground,var(--sidebar))]">{children}</span>
      ) : (
        <Icon name={children} className="size-[72%] text-[color:var(--ground,var(--sidebar))]" />
      )}
    </span>
  );
}

/** The provider's logo, filling its box. */
export function ProviderLogo({ providerId }: { providerId: string }) {
  const { providers } = useProviders();
  return (
    <ProviderIcon providerKind="agent" provider={providers.find((p) => p.id === providerId) ?? { id: providerId }} className="size-full" aria-hidden />
  );
}

/** Kinds shown even over another plugin's row status. */
const OVERRIDES_ROW_STATUS = new Set(["runtime", "unread-error", "waiting-for-input"]);

export function ThreadOrb({ thread, burst }: { thread: PluginSidebarThread; burst?: boolean }) {
  const rowStatus = useSidebarThreadRowStatus(thread.id);
  const logo = <ProviderLogo providerId={thread.providerId} />;
  if (rowStatus && !OVERRIDES_ROW_STATUS.has(thread.indicator)) {
    return (
      <Orb
        look={{ icon: "", className: "text-muted-foreground", label: rowStatus.label }}
        mark={
          <span className="absolute -right-1 -bottom-1 flex size-4 items-center justify-center rounded-full bg-(--ground,var(--sidebar))">
            <ThreadStatusGlyph indicator={thread.indicator} rowStatus={rowStatus} size="compact" />
          </span>
        }
      >
        {logo}
      </Orb>
    );
  }
  return (
    <Orb look={lookOf(thread)} burst={burst}>
      {logo}
    </Orb>
  );
}
