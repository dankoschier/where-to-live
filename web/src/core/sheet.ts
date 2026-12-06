import { el } from "./dom";
import { reducedMotion } from "./theme";

/**
 * Phone layout: turns a floating card into a bottom sheet with three resting heights.
 * - peek: just the top of the card (down to a marker element, e.g. the search box)
 * - half: about half the screen, map still visible above
 * - full: almost the whole screen
 * Drag the handle (or tap it to step up) to change height. On wider screens it does nothing.
 */

export type SheetState = "peek" | "half" | "full";

// narrow screens, and phones turned sideways (wide but short)
export const PHONE = window.matchMedia("(max-width: 800px), (max-height: 500px)");
// phones held sideways: the sheets become a full-height column on the left instead
export const SIDE = window.matchMedia("(max-height: 500px) and (min-width: 600px)");

export interface SheetOptions {
  /** element whose bottom edge marks the "peek" height */
  peekTo: () => HTMLElement | null;
  label: string;
  onChange?: (visibleHeight: number) => void;
}

export class Sheet {
  state: SheetState = "peek";
  private handle: HTMLButtonElement;

  constructor(
    private root: HTMLElement,
    private opts: SheetOptions,
  ) {
    this.handle = el("button", { type: "button", class: "sheet-handle", "aria-label": `Resize ${opts.label}` }, el("i"));
    this.handle.addEventListener("click", (e) => {
      if (this.dragged) return e.preventDefault();
      this.set(this.state === "peek" ? "half" : this.state === "half" ? "full" : "peek");
    });
    this.bindDrag();
    PHONE.addEventListener("change", () => this.apply());
    SIDE.addEventListener("change", () => this.apply());
    window.addEventListener("resize", () => this.apply(false));
  }

  /** The handle must be the sheet's first child; call after (re)rendering the content. */
  attach() {
    if (this.root.firstChild !== this.handle) this.root.prepend(this.handle);
    if (PHONE.matches) this.apply(false);
  }

  get active() {
    return PHONE.matches && !this.root.hidden;
  }

  private heights(): Record<SheetState, number> {
    const vh = window.visualViewport?.height ?? window.innerHeight;
    const marker = this.opts.peekTo();
    const peek = marker ? Math.min(marker.offsetTop + marker.offsetHeight + 14, vh * 0.5) : 140;
    // full stops below the legend strip across the top
    return { peek, half: Math.max(vh * 0.5, peek + 80), full: vh - 84 };
  }

  set(state: SheetState, animate = true) {
    this.state = state;
    this.apply(animate);
  }

  private apply(animate = true) {
    const r = this.root;
    if (!PHONE.matches || SIDE.matches) {
      r.style.height = "";
      r.classList.remove("sheet", "sheet-peek", "sheet-half", "sheet-full", "sheet-instant");
      this.opts.onChange?.(0);
      return;
    }
    const h = this.heights()[this.state];
    r.classList.add("sheet");
    r.classList.toggle("sheet-instant", !animate || reducedMotion());
    for (const s of ["peek", "half", "full"] as const) r.classList.toggle(`sheet-${s}`, s === this.state);
    r.style.height = `${Math.round(h)}px`;
    if (this.state === "peek") r.scrollTop = 0;
    this.handle.setAttribute("aria-expanded", String(this.state !== "peek"));
    if (!r.hidden) this.opts.onChange?.(h);
  }

  private dragged = false;

  private bindDrag() {
    let start: { y: number; h: number; t: number } | null = null;
    let last = { y: 0, t: 0 };
    this.handle.addEventListener("pointerdown", (e) => {
      if (!PHONE.matches) return;
      this.handle.setPointerCapture(e.pointerId);
      start = { y: e.clientY, h: this.root.getBoundingClientRect().height, t: e.timeStamp };
      last = { y: e.clientY, t: e.timeStamp };
      this.dragged = false;
    });
    this.handle.addEventListener("pointermove", (e) => {
      if (!start) return;
      const dy = start.y - e.clientY;
      if (Math.abs(dy) > 6) this.dragged = true;
      if (!this.dragged) return;
      const hs = this.heights();
      const h = Math.min(Math.max(start.h + dy, hs.peek * 0.8), hs.full);
      this.root.classList.add("sheet-instant");
      this.root.style.height = `${Math.round(h)}px`;
      last = { y: e.clientY, t: e.timeStamp };
    });
    const end = (e: PointerEvent) => {
      if (!start) return;
      const s = start;
      start = null;
      if (!this.dragged) return;
      // snap to the nearest height, nudged by a quick flick
      const velocity = (last.y - e.clientY) / Math.max(e.timeStamp - last.t, 16) || (s.y - e.clientY) / Math.max(e.timeStamp - s.t, 16);
      const h = this.root.getBoundingClientRect().height + velocity * 180;
      const hs = this.heights();
      const nearest = (Object.keys(hs) as SheetState[]).reduce((a, b) => (Math.abs(hs[b] - h) < Math.abs(hs[a] - h) ? b : a));
      this.set(nearest);
      // let the click that follows a drag be ignored, then clear the flag
      window.setTimeout(() => (this.dragged = false), 50);
    };
    this.handle.addEventListener("pointerup", end);
    this.handle.addEventListener("pointercancel", end);
  }
}
