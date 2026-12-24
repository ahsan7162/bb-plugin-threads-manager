// The list's motion: rows and group headers glide to a new place instead of jumping there, one
// highlight follows the pointer from row to row, and the orbs swell as it comes near them.
// No library: Web Animations and transitions.
import { useLayoutEffect, useRef, type PointerEvent, type RefObject } from "react";
import { REDUCED_MOTION_QUERY } from "@/components/ui/hooks/use-media-query";

/**
 * A row arriving in a group (it opened, or the thread moved in) rises 10px and settles, staggered
 * by --stagger; its orb pops in with it. Reduced motion keeps a 150ms fade only.
 */
export const ROW_ENTER =
  "animate-in fade-in slide-in-from-bottom-2.5 duration-350 ease-[cubic-bezier(0.22,1,0.36,1)] [--tw-animation-fill-mode:both] [--tw-animation-delay:var(--stagger)] motion-reduce:duration-150 motion-reduce:[--tw-enter-translate-y:0] motion-reduce:[--tw-animation-delay:0s]";
export const ORB_ENTER = "animate-[tl-pop_480ms_cubic-bezier(0.22,1,0.36,1)_var(--stagger)_backwards] motion-reduce:animate-none";
/** Stagger 35ms per row, capped at 7 rows (245ms) so a long group never waits on its tail. */
export const staggerOf = (index: number) => `${Math.min(index, 7) * 35}ms`;
/** What springs: it goes a little past its mark and comes back. */
export const SPRING = "ease-[cubic-bezier(0.34,1.56,0.64,1)]";
/** The highlight that travels between rows: an empty element inside the list, handed to `useListMotion`. */
export const GLOW =
  "pointer-events-none absolute top-0 left-0 rounded-xl bg-state-hover bg-[radial-gradient(110px_circle_at_var(--x,50%)_var(--y,50%),color-mix(in_oklab,var(--primary)_13%,transparent),transparent)] transition-[transform,width,height,opacity] duration-280 ease-[cubic-bezier(0.3,1.35,0.5,1)] motion-reduce:transition-none";

const GLIDE_MS = 340;
/** A little past its place and back. */
const GLIDE_EASE = "cubic-bezier(0.3, 1.25, 0.5, 1)";
/** Under this a move is a row's own 10px entrance; over the other it would be a blur across the list. */
const MIN_GLIDE_PX = 12;
const MAX_GLIDE_PX = 900;
/** How far the pointer is felt, and how much the orb right under it grows. */
const SWELL_PX = 96;
const SWELL = 0.18;
/** From a row's top to the middle of its orb. */
const ORB_MIDDLE_PX = 26;

/**
 * Call on every render of the list. Elements marked `data-glide="<id>"` are measured after the
 * DOM changed and slide in from where that id was before, also when React rebuilt the row in
 * another group. `[data-orb]` inside them swell near the pointer. `glow` is the highlight element; spread the returned handlers on the list.
 */
export function useListMotion(list: RefObject<HTMLElement | null>, glow: RefObject<HTMLElement | null>) {
  const tops = useRef(new Map<string, number>());
  const known = useRef(new WeakSet<Element>());
  const gliding = useRef(new Map<HTMLElement, Animation>());
  const hovered = useRef<HTMLElement | null>(null);
  const swollen = useRef(new Set<HTMLElement>());
  const frame = useRef(0);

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

  const settle = () => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    for (const orb of swollen.current) orb.style.scale = "";
    swollen.current.clear();
  };

  return {
    onPointerMove: (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || frame.current) return;
      const { clientX, clientY } = event;
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        const root = list.current;
        if (!root) return;
        const base = root.getBoundingClientRect().top;
        const row = hovered.current;
        const mark = glow.current;
        const y = clientY - base;
        if (row && mark) {
          const rect = row.getBoundingClientRect();
          mark.style.setProperty("--x", `${clientX - rect.left}px`);
          mark.style.setProperty("--y", `${clientY - rect.top}px`);
        }
        if (window.matchMedia(REDUCED_MOTION_QUERY).matches) return;
        // The tops are those of the last render, so nothing is measured row by row here.
        const near = new Set<HTMLElement>();
        for (const [id, top] of tops.current) {
          const away = Math.abs(y - top - ORB_MIDDLE_PX);
          if (away > SWELL_PX) continue;
          const orb = root.querySelector<HTMLElement>(`[data-glide="${CSS.escape(id)}"] [data-orb]`);
          if (!orb) continue;
          near.add(orb);
          orb.style.scale = (1 + SWELL * Math.cos((away / SWELL_PX) * (Math.PI / 2)) ** 2).toFixed(3);
        }
        for (const orb of swollen.current) if (!near.has(orb)) orb.style.scale = "";
        swollen.current = near;
      });
    },
    onPointerOver: (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      const row = (event.target as Element).closest<HTMLElement>("[data-row], [data-glow]");
      if (row === hovered.current) return;
      hovered.current = row;
      placeGlow();
    },
    onPointerLeave: () => {
      settle();
      hovered.current = null;
      placeGlow();
    },
  };
}
