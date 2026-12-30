// A thread's pull requests: the chip on its row, and the card with the way to a merge.
import { useEffect, useState, type ComponentPropsWithRef } from "react";
import { UrlLink, useSdk } from "@get-bb/plugin-sdk/app";
import type { PullRequest } from "./contract";
import { Aura, BesideCard, rise } from "./hover-card";
import { parsePrUrl, prSteps, prVerdict, type PrStep, type PrTone } from "./organize";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

/** The PR Dashboard plugin ("My PRs"). While it runs, PRs open in its page instead of the browser. */
const MY_PRS_PLUGIN = "bb-github-pr-dashboard";
/** Whether My PRs is installed, enabled and running; checked again whenever `tick` changes. */
export function useMyPrsAvailable(tick: number): boolean {
  const sdk = useSdk();
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let live = true;
    sdk.plugins.list().then(
      ({ plugins }) => {
        if (live) setAvailable(plugins.some((p) => p.id === MY_PRS_PLUGIN && p.enabled && p.status === "running"));
      },
      () => {
        if (live) setAvailable(false);
      },
    );
    return () => {
      live = false;
    };
  }, [sdk, tick]);
  return available;
}

export const PR_STATES: Record<PullRequest["state"], { icon: string; className: string; label: string }> = {
  open: { icon: "GitPullRequestArrow", className: "text-success-foreground", label: "Open" },
  draft: { icon: "GitPullRequestDraft", className: "text-muted-foreground", label: "Draft" },
  merged: { icon: "GitMerge", className: "text-pr-merged", label: "Merged" },
  closed: { icon: "GitPullRequestClosed", className: "text-destructive-text", label: "Closed" },
  unknown: { icon: "GitPullRequest", className: "text-muted-foreground", label: "Pull request" },
};
const TONES: Record<PrTone, { icon: string; className: string }> = {
  good: { icon: "Check", className: "text-success-foreground" },
  bad: { icon: "X", className: "text-destructive-text" },
  wait: { icon: "Clock", className: "text-warning-text" },
  quiet: { icon: "Minus", className: "text-muted-foreground" },
};

/** "owner/repo #123" from the PR link. */
export function prPlace(pr: PullRequest): string {
  const parsed = parsePrUrl(pr.url);
  return parsed ? `${parsed.owner}/${parsed.repo} #${pr.number}` : `#${pr.number}`;
}

/**
 * Opens a PR in My PRs when that plugin runs (an in-app link bb routes in place), else on
 * GitHub in the browser.
 */
export function PrLink({
  pr,
  myPrs,
  onNavigate,
  ...props
}: { pr: PullRequest; myPrs: boolean; onNavigate: () => void } & Omit<ComponentPropsWithRef<"a">, "href">) {
  const parsed = parsePrUrl(pr.url);
  if (myPrs && parsed) {
    const path = [parsed.owner, parsed.repo, String(parsed.number)].map(encodeURIComponent).join("/");
    return <a href={`/plugins/${MY_PRS_PLUGIN}/prs/${path}`} onClick={onNavigate} {...props} />;
  }
  return <UrlLink href={pr.url} {...props} />;
}

/** Of several, the one furthest from done: stopped, then waiting, then clear; else the newest. */
const leadOf = (prs: readonly PullRequest[]): PullRequest =>
  (["bad", "wait", "good"] as const).map((tone) => prs.find((pr) => prVerdict(pr).tone === tone)).find((pr) => pr !== undefined) ?? prs[0]!;

/** On the row: the PR's number in its state's colour, then where it stands. With one PR it is also the link. */
export function PrSummary({
  prs,
  myPrs,
  onNavigate,
  disabled,
}: {
  prs: PullRequest[];
  myPrs: boolean;
  onNavigate: () => void;
  /** No card just now. */
  disabled: boolean;
}) {
  const lead = leadOf(prs);
  const state = PR_STATES[lead.state] ?? PR_STATES.unknown;
  const verdict = prVerdict(lead);
  const label = [
    prs.length > 1 ? `${prs.length} pull requests` : "",
    `${state.label} pull request ${prPlace(lead)}`,
    verdict.text,
  ].filter(Boolean).join(", ");
  const className =
    "group/pr relative z-10 flex min-w-0 items-center gap-2 rounded-full text-xs leading-4 transition-[scale] duration-200 ease-[cubic-bezier(0.34,1.56,0.64,1)] hover:scale-[1.03] active:scale-95 motion-reduce:transition-none";
  const content = (
    <>
      <span className={cn("relative flex shrink-0 items-center gap-1.5 rounded-full px-2 py-1 font-medium tabular-nums", state.className)}>
        <span className="absolute inset-0 rounded-full bg-current opacity-10 transition-opacity duration-150 group-hover/pr:opacity-20" aria-hidden />
        <Icon name={state.icon} className="relative size-3.5 transition-transform duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)] group-hover/pr:-rotate-12 motion-reduce:transition-none" aria-hidden />
        <span className="relative">#{lead.number}</span>
      </span>
      {prs.length > 1 ? <span className="shrink-0 text-muted-foreground tabular-nums">+{prs.length - 1}</span> : null}
      <span className={cn("truncate", TONES[verdict.tone].className)}>{verdict.text}</span>
    </>
  );
  return (
    <BesideCard
      className="w-84"
      disabled={disabled}
      closeDelay={500}
      trigger={
        prs.length === 1 ? (
          <PrLink pr={lead} myPrs={myPrs} onNavigate={onNavigate} aria-label={label} className={className}>
            {content}
          </PrLink>
        ) : (
          <button type="button" aria-label={label} className={className}>
            {content}
          </button>
        )
      }
    >
      <PrCard prs={prs} myPrs={myPrs} onNavigate={onNavigate} />
    </BesideCard>
  );
}

/** One PR at a time; with several, a chip each on top. */
export function PrCard({ prs, myPrs, onNavigate }: { prs: PullRequest[]; myPrs: boolean; onNavigate: () => void }) {
  const [picked, setPicked] = useState<string | null>(null);
  const pr = prs.find((p) => p.url === picked) ?? leadOf(prs);
  const state = PR_STATES[pr.state] ?? PR_STATES.unknown;
  const verdict = prVerdict(pr);
  const steps = prSteps(pr);
  return (
    <div className="relative">
      <Aura key={state.label} className={state.className} />
      {prs.length > 1 ? (
        <div role="group" aria-label="Pull requests" className="relative flex max-h-24 flex-wrap gap-1.5 overflow-y-auto px-3 pt-3">
          {prs.map((p) => {
            const look = PR_STATES[p.state] ?? PR_STATES.unknown;
            return (
              <button
                key={p.url}
                type="button"
                aria-pressed={p === pr}
                title={p.title}
                onClick={() => setPicked(p.url)}
                className={cn(
                  "flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs leading-4 tabular-nums transition-[background-color,border-color,scale] duration-150 hover:bg-state-hover active:scale-92",
                  p === pr ? "border-border bg-popover font-medium shadow-sm" : "border-transparent text-muted-foreground",
                )}
              >
                <Icon name={look.icon} className={cn("size-3.5", look.className)} aria-hidden />#{p.number}
              </button>
            );
          })}
        </div>
      ) : null}
      {/* Keyed, so the next PR's card builds up again. */}
      <PrLink key={pr.url} pr={pr} myPrs={myPrs} onNavigate={onNavigate} className="group/card relative flex flex-col gap-4 p-4 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
        <span className="flex items-start gap-3">
          <span
            className={cn(
              "relative flex size-10 shrink-0 items-center justify-center rounded-2xl animate-[tl-pop_420ms_cubic-bezier(0.22,1,0.36,1)_both] motion-reduce:animate-none",
              state.className,
            )}
          >
            <span className="absolute inset-0 rounded-2xl bg-current opacity-15" aria-hidden />
            <Icon name={state.icon} className="relative size-5" aria-hidden />
          </span>
          <span style={rise(0).style} className={cn("min-w-0 flex-1", rise(0).className)}>
            <span className="line-clamp-2 text-sm leading-5 font-medium text-balance text-foreground group-hover/card:underline">{pr.title}</span>
            <span className="mt-0.5 block truncate text-xs leading-4 text-muted-foreground">{prPlace(pr)}</span>
            {pr.headRefName ? <span className="block truncate font-mono text-[11px] leading-4 text-muted-foreground">{pr.headRefName}</span> : null}
          </span>
          <Icon
            name="ArrowUpRight"
            fallback="ArrowRight"
            className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-out group-hover/card:translate-x-0.5 group-hover/card:-translate-y-0.5"
            aria-hidden
          />
        </span>
        <span
          style={rise(1).style}
          className={cn("relative flex items-center gap-2 rounded-xl px-3 py-2 text-[13px] leading-5 font-medium", pr.state === "merged" ? state.className : TONES[verdict.tone].className, rise(1).className)}
        >
          <span className="absolute inset-0 rounded-xl bg-current opacity-10" aria-hidden />
          <Icon name={pr.state === "merged" ? "GitMerge" : TONES[verdict.tone].icon} className="relative size-4" aria-hidden />
          <span className="relative">{verdict.text}</span>
        </span>
        {steps ? <Track steps={steps} checks={pr.checks} /> : null}
        {pr.additions !== undefined && pr.deletions !== undefined && pr.additions + pr.deletions > 0 ? (
          <span style={rise(3).style} className={cn("flex items-center gap-3 font-mono text-[11px] leading-4 tabular-nums", rise(3).className)}>
            <span className="text-success-foreground">+{pr.additions}</span>
            <span className="flex h-1.5 min-w-0 flex-1 origin-left gap-0.5 animate-[tl-fill_600ms_cubic-bezier(0.22,1,0.36,1)_300ms_both] motion-reduce:animate-none" aria-hidden>
              <span style={{ flexGrow: pr.additions }} className={cn("rounded-full bg-success-foreground", pr.additions > 0 && "min-w-1.5")} />
              <span style={{ flexGrow: pr.deletions }} className={cn("rounded-full bg-destructive-text", pr.deletions > 0 && "min-w-1.5")} />
            </span>
            <span className="text-destructive-text">−{pr.deletions}</span>
          </span>
        ) : null}
      </PrLink>
    </div>
  );
}

const STEP_LABELS: Record<PrStep["key"], string> = { checks: "Checks", review: "Review", comments: "Comments", merge: "Merge" };

/** Checks, review, comments, merge: joined by a line that is green as far as the way is clear. */
function Track({ steps, checks }: { steps: PrStep[]; checks: PullRequest["checks"] }) {
  const clear = steps.findIndex((step) => step.tone === "bad" || step.tone === "wait");
  return (
    <span className="grid grid-cols-4">
      {steps.map((step, i) => {
        const tone = TONES[step.tone];
        const icon = step.key === "merge" ? (step.tone === "bad" ? "DiffConflict" : "GitMerge") : step.key === "comments" ? "MessageSquare" : tone.icon;
        return (
          <span key={step.key} style={rise(2 + i * 0.6).style} className={cn("relative flex min-w-0 flex-col items-center text-center", rise(0).className)}>
            {i > 0 ? (
              <span
                aria-hidden
                style={{ animationDelay: `${260 + i * 110}ms` }}
                className={cn(
                  "absolute top-[17px] right-[calc(50%+21px)] h-0.5 w-[calc(100%-42px)] origin-left rounded-full animate-[tl-fill_360ms_ease-out_both] motion-reduce:animate-none",
                  clear === -1 || i <= clear ? "bg-success-foreground/60" : "bg-border",
                )}
              />
            ) : null}
            <span className={cn("relative flex size-9 items-center justify-center", tone.className)}>
              {step.key === "checks" ? <CheckRing checks={checks} /> : <span className={cn("absolute inset-0 rounded-full border-2 border-current", step.tone === "quiet" ? "opacity-25" : "opacity-60")} aria-hidden />}
              <Icon name={icon} className="relative size-4" aria-hidden />
            </span>
            <span className="mt-1.5 text-[11px] leading-4 text-muted-foreground">{STEP_LABELS[step.key]}</span>
            <span className={cn("max-w-full truncate text-xs leading-4 font-medium", step.tone === "quiet" ? "text-foreground/70" : tone.className)}>{step.text}</span>
          </span>
        );
      })}
    </span>
  );
}

/** Passed, failed and running checks as shares of one ring; the running part pulses. */
function CheckRing({ checks }: { checks: PullRequest["checks"] }) {
  const parts = [
    { n: checks.passedCount ?? 0, className: "text-success-foreground" },
    { n: checks.failedCount ?? 0, className: "text-destructive-text" },
    { n: checks.pendingCount ?? 0, className: "text-warning-text animate-pulse motion-reduce:animate-none" },
  ].filter((part) => part.n > 0);
  const total = parts.reduce((n, part) => n + part.n, 0);
  const gap = parts.length > 1 ? 5 : 0;
  let from = 0;
  return (
    <svg viewBox="0 0 36 36" fill="none" stroke="currentColor" strokeWidth="3" className="absolute inset-0 size-full -rotate-90" aria-hidden>
      {total === 0 ? <circle cx="18" cy="18" r="16" opacity="0.3" /> : null}
      {parts.map((part) => {
        const share = (part.n / total) * 100;
        const start = from;
        from += share;
        return (
          <circle
            key={part.className}
            cx="18"
            cy="18"
            r="16"
            pathLength="100"
            strokeDasharray={`${Math.max(share - gap, 1)} 100`}
            strokeDashoffset={-start}
            className={part.className}
          />
        );
      })}
    </svg>
  );
}
