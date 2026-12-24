// What each running thread is doing now. Kept outside the list, so a new step re-renders its own
// row and not all of them.
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { experimental_useRpcKeyedQuery as useRpcKeyedQuery } from "@get-bb/plugin-sdk/app";
import { rpcContract } from "./contract";

const REFRESH_MS = 4_000;
const steps = new Map<string, string>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The step of a running thread; pass null for one that isn't running. */
export const useStep = (threadId: string | null) =>
  useSyncExternalStore(subscribe, () => (threadId === null ? null : (steps.get(threadId) ?? null)));

/** Draws nothing: asks what `threadIds` (joined by newlines) are doing, on a timer while the page shows. */
export function StepPoller({ threadIds }: { threadIds: string }) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!threadIds) return;
    const timer = setInterval(() => {
      if (!document.hidden) setTick((n) => n + 1);
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [threadIds]);
  const keys = useMemo(() => (threadIds ? threadIds.split("\n").map((id) => `${id}~${tick}`) : []), [threadIds, tick]);
  const data = useRpcKeyedQuery({ contract: rpcContract, method: "steps", keys, enabled: keys.length > 0 }).data;
  useEffect(() => {
    // A thread that stopped forgets its step, so its next run doesn't open on an old one.
    const running = new Set(threadIds.split("\n"));
    for (const id of [...steps.keys()]) if (!running.has(id)) steps.delete(id);
    for (const [key, { step }] of Object.entries(data ?? {})) if (step) steps.set(key.slice(0, key.lastIndexOf("~")), step);
    for (const listener of listeners) listener();
  }, [data, threadIds]);
  return null;
}
