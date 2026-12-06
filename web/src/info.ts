import { el } from "./dom";

/**
 * Small encircled "i" buttons with an explanation. One shared tooltip floats above everything
 * (so card edges never clip it); it opens on hover or keyboard focus, and a tap toggles it.
 */

let tip: HTMLElement;
let owner: HTMLElement | null = null;
// how the open tip was opened: a second tap closes a tapped tip, but not one just opened by focus
let openedBy: "hover" | "focus" | "tap" | null = null;

export function infoButton(topic: string, text: string): HTMLButtonElement {
  return el("button", { type: "button", class: "info", "aria-label": `How ${topic} is worked out`, "data-info": text, text: "i" });
}

function place(b: HTMLElement) {
  const r = b.getBoundingClientRect();
  const { width, height } = tip.getBoundingClientRect();
  const left = Math.min(Math.max(r.left + r.width / 2 - width / 2, 8), window.innerWidth - width - 8);
  const below = r.bottom + 8;
  const top = below + height > window.innerHeight - 8 ? r.top - height - 8 : below;
  tip.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
}

function show(b: HTMLElement, by: "hover" | "focus" | "tap") {
  if (owner && owner !== b) owner.removeAttribute("aria-describedby");
  owner = b;
  openedBy = by;
  tip.textContent = b.dataset.info ?? "";
  tip.hidden = false;
  b.setAttribute("aria-describedby", tip.id);
  place(b);
}

function hide() {
  owner?.removeAttribute("aria-describedby");
  owner = null;
  openedBy = null;
  tip.hidden = true;
}

const infoOf = (t: EventTarget | null) => (t instanceof Element ? t.closest<HTMLElement>(".info") : null);

export function initInfoTips() {
  tip = el("div", { id: "infotip", class: "infotip", role: "tooltip", hidden: true });
  document.body.append(tip);
  document.addEventListener("pointerover", (e) => {
    const b = infoOf(e.target);
    if (b && e.pointerType === "mouse") show(b, "hover");
  });
  document.addEventListener("pointerout", (e) => {
    const b = infoOf(e.target);
    if (b && b === owner && e.pointerType === "mouse" && !b.contains(e.relatedTarget as Node | null)) hide();
  });
  document.addEventListener("focusin", (e) => {
    const b = infoOf(e.target);
    if (b && owner !== b) show(b, "focus");
  });
  document.addEventListener("focusout", (e) => {
    if (infoOf(e.target) === owner) hide();
  });
  // taps toggle; a tap anywhere else closes. Captured so the "i" never also triggers its row.
  document.addEventListener(
    "click",
    (e) => {
      const b = infoOf(e.target);
      if (b) {
        e.preventDefault();
        e.stopPropagation();
        if (owner === b && openedBy === "tap") hide();
        else show(b, "tap");
      } else if (owner) hide();
    },
    true,
  );
  document.addEventListener("keydown", (e) => e.key === "Escape" && hide());
  document.addEventListener("scroll", () => owner && hide(), true);
}
