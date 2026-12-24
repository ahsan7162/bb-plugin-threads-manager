// Snoozing a thread: put away until a time or until it has news. The list draws the shelf; this
// is the menu on a row and on a selection, and the Snooze entry in every bb thread menu.
import { useMemo, type ReactElement } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  experimental_THREAD_ACTION_GROUPS as THREAD_ACTION_GROUPS,
  experimental_showErrorToast as showErrorToast,
  experimental_useRpcMutation as useRpcMutation,
  experimental_useRpcQuery as useRpcQuery,
  experimental_useSidebarThreads as useSidebarThreads,
  type PluginThreadActionRegistration,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { rpcContract } from "./contract";
import { formatClock, snoozable, snoozeChoices, type Snooze } from "./organize";
import { usePortalScopeProps } from "@/lib/portal-scope";

const NONE: Readonly<Record<string, Snooze>> = {};
export function useSnoozes(): Readonly<Record<string, Snooze>> {
  return useRpcQuery({ contract: rpcContract, method: "snoozes", input: {} }).data ?? NONE;
}

export interface SnoozeActions {
  /** Worked out when asked: every row's menu holds these actions, and few are ever opened. */
  canSnooze: (threadId: string) => boolean;
  snooze: (threadIds: readonly string[], until: number | null) => void;
  wake: (threadIds: readonly string[]) => void;
}
export function useSnoozeActions(): SnoozeActions {
  // Predicted, so a row leaves or returns at once; a failed write puts it back.
  const { mutate: snoozeRpc } = useRpcMutation({
    contract: rpcContract,
    method: "snooze",
    optimistic: ({ threadIds, until }, cache) => {
      const at = Date.now();
      cache.update("snoozes", {}, (all) => ({ ...all, ...Object.fromEntries(threadIds.map((id) => [id, { at, until }])) }));
    },
  });
  const { mutate: wakeRpc } = useRpcMutation({
    contract: rpcContract,
    method: "wake",
    optimistic: ({ threadIds }, cache) =>
      cache.update("snoozes", {}, (all) => Object.fromEntries(Object.entries(all).filter(([id]) => !threadIds.includes(id)))),
  });
  const { threads } = useSidebarThreads();
  return useMemo(() => {
    let able: Set<string> | null = null;
    const canSnooze = (id: string) => (able ??= snoozable(threads.filter((t) => !t.isArchived))).has(id);
    const failed = (error: unknown) => showErrorToast({ error, fallbackMessage: "Couldn't change the snooze" });
    const wake = (threadIds: readonly string[]) => void wakeRpc({ threadIds: [...threadIds] }).catch(failed);
    return {
      canSnooze,
      wake,
      snooze: (threadIds, until) => {
        const ids = threadIds.filter(canSnooze);
        const left = threadIds.length - ids.length;
        const why = "Threads that need you, and agents of another thread, can't be snoozed.";
        if (ids.length === 0) return void toast("Nothing snoozed", { description: why });
        void snoozeRpc({ threadIds: ids, until }).then(
          () =>
            toast(`${ids.length === 1 ? "Snoozed" : `${ids.length} threads snoozed`} ${backLabel(until)}`, {
              description: left > 0 ? `${left} left in the list. ${why}` : undefined,
              action: { label: "Undo", onClick: () => wake(ids) },
            }),
          failed,
        );
      },
    };
  }, [threads, snoozeRpc, wakeRpc]);
}

export const backLabel = (until: number | null) => (until === null ? "until it has news" : `until ${formatClock(until)}`);

/** The snooze times behind `trigger`, which must be a button. */
export function SnoozeMenu({ trigger, onPick }: { trigger: ReactElement; onPick: (until: number | null) => void }) {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          {...usePortalScopeProps()}
          align="end"
          sideOffset={6}
          collisionPadding={8}
          className="z-50 flex min-w-48 flex-col rounded-lg border border-border bg-popover p-1 text-[13px] text-popover-foreground shadow-lg animate-in fade-in zoom-in-95 duration-150 ease-out data-[state=closed]:animate-out data-[state=closed]:fade-out data-[state=closed]:duration-100 motion-reduce:[--tw-enter-scale:1]"
        >
          <DropdownMenu.Label className="px-2 pt-1 pb-1.5 text-[11px] text-muted-foreground">Snooze</DropdownMenu.Label>
          {snoozeChoices(Date.now()).map((choice) => (
            <DropdownMenu.Item
              key={choice.id}
              onSelect={() => onPick(choice.until)}
              className="cursor-default rounded-md px-2 py-1.5 outline-none data-highlighted:bg-state-hover"
            >
              {choice.label}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

const WAKE = "wake";
/** Snooze in bb's own thread menus: the header, a row's menu, right-click, long-press and a selection. */
export const snoozeAction: PluginThreadActionRegistration<{ snoozes: Readonly<Record<string, Snooze>> } & SnoozeActions> = {
  id: "snooze",
  title: "Snooze",
  icon: "Clock",
  group: THREAD_ACTION_GROUPS.organize,
  order: 90,
  useData: () => {
    const snoozes = useSnoozes();
    const actions = useSnoozeActions();
    return { snoozes, ...actions };
  },
  item: ({ thread, data }) => {
    if (thread.archivedAt !== null || thread.isHidden) return null;
    const now = Date.now();
    const current = data.snoozes[thread.id];
    const active = current && (current.until === null || current.until > now) ? current : null;
    if (!active && !data.canSnooze(thread.id)) return null;
    const choices = snoozeChoices(now);
    return {
      label: "Snooze",
      icon: "Clock",
      detail: active ? `Snoozed ${backLabel(active.until)}` : undefined,
      choices: {
        items: [...(active ? [{ id: WAKE, label: "Wake now" }] : []), ...choices.map(({ id, label }) => ({ id, label }))],
      },
      run: ({ value }) => {
        const choice = choices.find((c) => c.id === value);
        if (value === WAKE) data.wake([thread.id]);
        else if (choice) data.snooze([thread.id], choice.until);
      },
    };
  },
  experimental_bulkItem: ({ threads, data }) => {
    const ids = threads.filter((t) => t.archivedAt === null && data.canSnooze(t.id)).map((t) => t.id);
    if (ids.length === 0) return null;
    const choices = snoozeChoices(Date.now());
    return {
      label: "Snooze",
      icon: "Clock",
      choices: { items: choices.map(({ id, label }) => ({ id, label })) },
      run: ({ value }) => {
        const choice = choices.find((c) => c.id === value);
        if (choice) data.snooze(ids, choice.until);
      },
    };
  },
};
