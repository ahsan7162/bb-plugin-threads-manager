// The list's motion: rows and group headers glide to a new place instead of jumping there, and
// one highlight follows the pointer from row to row. No library: Web Animations and a transition.
import { useLayoutEffect, useRef, type PointerEvent, type RefObject } from "react";
import { REDUCED_MOTION_QUERY } from "@/components/ui/hooks/use-media-query";

const GLIDE_MS = 240;
const GLIDE_EASE = "cubic-bezier(0.2, 0, 0, 1)";
/** Under this a move is a row's own 4px entrance; over the other it would be a blur across the list. */
const MIN_GLIDE_PX = 6;
const MAX_GLIDE_PX = 900;

/**
 * Call on every render of the list. Elements marked `data-glide="<id>"` are measured after the
 * DOM changed and slide in from where that id was before, also when React rebuilt the row in
 * another group. `glow` is the highlight element; spread the returned handlers on the list.
 */
export function useListMotion(list: RefObject<HTMLElement | null>, glow: RefObject<HTMLElement | null>) {
  const tops = useRef(new Map<string, number>());
  const known = useRef(new WeakSet<Element>());
  const gliding = useRef(new Map<HTMLElement, Animation>());
  const hovered = useRef<HTMLElement | null>(null);

  const placeGlow = () => {
    const root = list.current;
    const mark = glow.current;
    const row = hovered.current;
    if (!root || !mark) return;
    if (!row?.isConnected) {
      mark.style.opacity = "0";
      return;
    }
    const base = root.getBoundingClientRect();
    const rect = row.getBoundingClientRect();
    // Coming from nowhere it appears in place; only from another row does it travel.
    const appearing = mark.style.opacity !== "1";
    if (appearing) mark.style.transitionDuration = "0s";
    mark.style.transform = `translate(${rect.left - base.left}px, ${rect.top - base.top}px)`;
    mark.style.width = `${rect.width}px`;
    mark.style.height = `${rect.height}px`;
    if (appearing) void mark.offsetHeight;
    mark.style.transitionDuration = "";
    mark.style.opacity = "1";
  };

  useLayoutEffect(() => {
    const root = list.current;
    if (!root) return;
    const rows = [...root.querySelectorAll<HTMLElement>("[data-glide]")];
    const base = root.getBoundingClientRect().top;
    const topOf = (row: HTMLElement) => row.getBoundingClientRect().top - base;
    const from = new Map(tops.current);
    // Caught mid-glide: carry on from where it is on screen. All reads come before the cancels, and
    // all measuring after them, so the browser lays the list out twice and not once per row.
    for (const row of gliding.current.keys()) if (row.isConnected) from.set(row.dataset.glide!, topOf(row));
    for (const glide of gliding.current.values()) glide.cancel();
    gliding.current.clear();
    const now = new Map(rows.map((row) => [row.dataset.glide!, topOf(row)]));
    tops.current = now;
    const still = window.matchMedia(REDUCED_MOTION_QUERY).matches;
    const onScreen = (top: number) => base + top > -100 && base + top < window.innerHeight;
    for (const row of rows) {
      const id = row.dataset.glide!;
      const before = from.get(id);
      const after = now.get(id)!;
      const rebuilt = !known.current.has(row);
      known.current.add(row);
      if (before === undefined || still || !(onScreen(before) || onScreen(after))) continue;
      // A row that only moved to another group glides; it does not enter again.
      if (rebuilt) for (const enter of row.getAnimations()) enter.finish();
      const dy = before - after;
      if (Math.abs(dy) < MIN_GLIDE_PX || Math.abs(dy) > MAX_GLIDE_PX) continue;
      const glide = row.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }], {
        duration: GLIDE_MS,
        easing: GLIDE_EASE,
      });
      gliding.current.set(row, glide);
      glide.onfinish = () => gliding.current.delete(row);
    }
    placeGlow();
  });

  return {
    onPointerOver: (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      const row = (event.target as Element).closest<HTMLElement>("[data-row], [data-glow]");
      if (row === hovered.current) return;
      hovered.current = row;
      placeGlow();
    },
    onPointerLeave: () => {
      hovered.current = null;
      placeGlow();
    },
  };
}
