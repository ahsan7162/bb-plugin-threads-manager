// Dragging a row with the mouse: onto a section, among the pins, or back to the ungrouped rest.
// Pointer events, not HTML drag and drop, so bb's own drag-to-split keeps working: that one
// starts when the pointer leaves the sidebar, which is where this one stops.
import { useEffect, useRef, useState, type PointerEvent, type RefObject } from "react";
import type { DropTarget } from "./organize";

/** How far the pointer moves before a press is a drag. */
const DRAG_START_PX = 6;
/** How close to the list's edge scrolls it, and by how much per pointer move. */
const EDGE_PX = 36;
const EDGE_STEP_PX = 14;

export interface Drag {
  threadId: string;
  target: DropTarget | null;
}

const sameTarget = (a: DropTarget | null, b: DropTarget | null) => JSON.stringify(a) === JSON.stringify(b);

/** Where the pointer would drop: groups carry `data-drop`, and the pins `data-pin="<thread id>"`. */
function targetAt(x: number, y: number): DropTarget | null {
  const group = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-drop]");
  if (!group) return null;
  const drop = group.dataset.drop!;
  if (drop.startsWith("section:")) return { kind: "section", sectionId: drop.slice("section:".length) };
  if (drop !== "pinned") return { kind: "rest" };
  const pins = [...group.querySelectorAll<HTMLElement>("[data-pin]")];
  const after = pins.findIndex((pin) => {
    const rect = pin.getBoundingClientRect();
    return y < rect.top + rect.height / 2;
  });
  const at = after === -1 ? pins.length : after;
  return {
    kind: "pinned",
    previousThreadId: pins[at - 1]?.dataset.pin ?? null,
    nextThreadId: pins[at]?.dataset.pin ?? null,
  };
}

/**
 * `ghost` is the label that follows the pointer; it is moved directly, so the list renders only
 * when the drag starts, changes target or ends.
 */
export function useRowDrag(
  scroller: HTMLElement,
  ghost: RefObject<HTMLElement | null>,
  onDrop: (threadId: string, target: DropTarget) => void,
) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || event.pointerType !== "mouse") return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const pressed = event.target as Element;
    if (pressed.closest("button, input, textarea")) return;
    const threadId = pressed.closest<HTMLElement>("[data-row]")?.dataset.row;
    if (!threadId) return;
    const start = { x: event.clientX, y: event.clientY };
    let current: Drag | null = null;

    const move = (e: globalThis.PointerEvent) => {
      if (!current && Math.hypot(e.clientX - start.x, e.clientY - start.y) < DRAG_START_PX) return;
      const box = scroller.getBoundingClientRect();
      if (e.clientX > box.right || e.clientX < box.left) return end();
      // shortcut: scrolls only while the pointer moves; add a frame loop if long lists need a held drag.
      if (e.clientY < box.top + EDGE_PX) scroller.scrollBy({ top: -EDGE_STEP_PX });
      else if (e.clientY > box.bottom - EDGE_PX) scroller.scrollBy({ top: EDGE_STEP_PX });
      const target = targetAt(e.clientX, e.clientY);
      if (!current || !sameTarget(current.target, target)) {
        current = { threadId, target };
        setDrag(current);
      }
      if (ghost.current) ghost.current.style.transform = `translate(${e.clientX + 10}px, ${e.clientY + 8}px)`;
    };
    const up = () => {
      const dropped = current;
      end();
      if (!dropped) return;
      // The press that ends a drag is not a click on the row under it.
      const swallow = (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
      };
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
      if (dropped.target) onDrop(threadId, dropped.target);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") end();
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("keydown", key);
      stop.current = null;
      setDrag(null);
    };
    stop.current?.();
    stop.current = end;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", end);
    window.addEventListener("keydown", key);
  };
  return { drag, onPointerDown };
}
