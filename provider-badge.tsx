// The AI provider a thread or subagent runs on, as bb's provider icon. Hovering (or focusing)
// it shows the provider, the model and its reasoning level; the model is read only then.
import { useState } from "react";
import * as HoverCard from "@radix-ui/react-hover-card";
import {
  experimental_ProviderIcon as ProviderIcon,
  experimental_useProviders as useProviders,
  experimental_useRpcQuery as useRpcQuery,
} from "@get-bb/plugin-sdk/app";
import { rpcContract } from "./contract";
import { usePortalScopeProps } from "@/lib/portal-scope";
import { cn } from "@/lib/utils";

export function ProviderBadge({
  providerId,
  threadId,
  subagentId,
  focusable = true,
}: {
  providerId: string;
  threadId: string;
  /** For a subagent: its model comes from its own transcript, not the thread's settings. */
  subagentId?: string;
  /** False inside a link, where a second focus stop would be invalid. */
  focusable?: boolean;
}) {
  const { providers } = useProviders();
  const provider = providers.find((p) => p.id === providerId);
  const name = provider?.displayName ?? providerId;
  const [open, setOpen] = useState(false);
  const query = useRpcQuery({
    contract: rpcContract,
    method: "modelInfo",
    input: subagentId === undefined ? { threadId, providerId } : { threadId, providerId, subagentId },
    enabled: open,
  });
  const info = query.data;
  const reasoning = info?.reasoningLevel
    ? (provider?.reasoningLevels?.find((level) => level.id === info.reasoningLevel)?.label ?? info.reasoningLevel)
    : null;
  const model = info === undefined ? "Loading model…" : (info.modelName ?? info.model ?? "Model not recorded");
  const icon = provider ?? { id: providerId };
  return (
    <HoverCard.Root
      openDelay={150}
      closeDelay={100}
      onOpenChange={(next) => {
        setOpen(next);
        // A thread can switch model between turns; read it again on each hover.
        if (next && info !== undefined) void query.refetch();
      }}
    >
      <HoverCard.Trigger asChild>
        <span
          tabIndex={focusable ? 0 : undefined}
          aria-label={`Runs on ${name}`}
          className="relative z-10 flex shrink-0 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ProviderIcon providerKind="agent" provider={icon} className="size-3.5" aria-hidden />
        </span>
      </HoverCard.Trigger>
      <HoverCard.Portal>
        <HoverCard.Content
          {...usePortalScopeProps()}
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          className="z-50 flex max-w-72 flex-col gap-0.5 rounded-lg border border-border bg-popover px-2.5 py-2 text-xs text-popover-foreground shadow-lg animate-in fade-in zoom-in-95 duration-150 ease-out data-[state=closed]:animate-out data-[state=closed]:fade-out data-[state=closed]:zoom-out-95 data-[state=closed]:duration-100 data-[state=closed]:ease-in motion-reduce:[--tw-enter-scale:1] motion-reduce:[--tw-exit-scale:1]"
        >
          <span className="flex items-center gap-1.5 text-[13px] font-medium">
            <ProviderIcon providerKind="agent" provider={icon} className="size-3.5" aria-hidden />
            {name}
          </span>
          <span className={cn("text-muted-foreground", info === undefined && "animate-pulse motion-reduce:animate-none")}>
            {[info?.agentType, model, reasoning].filter(Boolean).join(" · ")}
          </span>
          {info?.model && info.modelName ? <span className="font-mono text-[11px] text-muted-foreground/70">{info.model}</span> : null}
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard.Root>
  );
}
