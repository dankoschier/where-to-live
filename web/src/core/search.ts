import { el } from "./dom";
import { prepare, score, type Prepared } from "./fuzzy";

export interface SearchItem {
  kind: string;
  name: string;
  lon: number;
  lat: number;
  /** set for an area's own result */
  areaId?: number;
  /** set for a plugin point (e.g. a school) */
  poiId?: string;
  /** the plugin it belongs to (set by the core) */
  poiLayer?: string;
  /** fixed second line, e.g. a school's phase and Ofsted grade */
  detail?: string;
  /** nudges ties toward the likelier kind of answer */
  boost: number;
  prep: Prepared;
}

export interface ResultInfo {
  sub: string;
  swatch?: { colour: string; text: string; ink: string; title: string };
}

export interface SearchHandlers {
  /** Live second line and score swatch for a result (scores change with the weights). */
  describe(item: SearchItem): ResultInfo;
  onPick(item: SearchItem): void;
  onClear(): void;
}

const MAX_RESULTS = 8;

export function searchItem(kind: string, name: string, lon: number, lat: number, boost: number, extra: Partial<SearchItem> = {}): SearchItem {
  return { kind, name, lon, lat, boost, prep: prepare(name), ...extra };
}

export class Search {
  readonly root: HTMLElement;
  private input: HTMLInputElement;
  private list: HTMLUListElement;
  private clear: HTMLButtonElement;
  private results: SearchItem[] = [];
  private active = -1;
  private timer: number | undefined;

  constructor(
    private items: SearchItem[],
    private handlers: SearchHandlers,
    private copy: { placeholder: string; tryHint: string } = { placeholder: "Search", tryHint: "another name" },
  ) {
    const placeholder = copy.placeholder;
    this.input = el("input", {
      type: "search",
      class: "search-input",
      placeholder,
      autocomplete: "off",
      spellcheck: "false",
      role: "combobox",
      "aria-expanded": "false",
      "aria-controls": "search-results",
      "aria-autocomplete": "list",
      "aria-label": `Search: ${placeholder.toLowerCase()}`,
    });
    this.clear = el("button", { type: "button", class: "search-clear", "aria-label": "Clear search", hidden: true });
    this.list = el("ul", { id: "search-results", class: "search-results", role: "listbox", hidden: true });
    this.root = el("div", { class: "search", role: "search" }, el("span", { class: "search-icon", "aria-hidden": "true" }), this.input, this.clear, this.list);

    this.input.addEventListener("input", () => {
      this.clear.hidden = !this.input.value;
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => this.run(), 60);
    });
    this.input.addEventListener("focus", () => this.input.value && this.run());
    this.input.addEventListener("blur", () => window.setTimeout(() => this.close(), 150));
    this.input.addEventListener("keydown", (e) => this.onKey(e));
    this.clear.addEventListener("click", () => {
      this.input.value = "";
      this.clear.hidden = true;
      this.close();
      this.handlers.onClear();
      this.input.focus();
    });
    // "/" jumps to the search box from anywhere, like many map sites
    document.addEventListener("keydown", (e) => {
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
      if (e.key === "/" && !typing) {
        e.preventDefault();
        this.input.focus();
        this.input.select();
      }
    });
  }

  private run() {
    const q = prepare(this.input.value);
    if (!q.compact) return this.close();
    this.results = this.items
      .map((item) => ({ item, s: score(q, item.prep) }))
      .filter((r) => r.s > 0)
      .sort((a, b) => b.s + b.item.boost - (a.s + a.item.boost) || a.item.name.length - b.item.name.length)
      .slice(0, MAX_RESULTS)
      .map((r) => r.item);
    this.active = this.results.length ? 0 : -1;
    this.render();
  }

  private render() {
    if (!this.results.length) {
      this.list.replaceChildren(el("li", { class: "search-empty", text: `Nothing matches “${this.input.value.trim()}”. Try ${this.copy.tryHint}.` }));
    } else {
      this.list.replaceChildren(
        ...this.results.map((item, i) => {
          const info = this.handlers.describe(item);
          const li = el(
            "li",
            { id: `search-opt-${i}`, role: "option", "aria-selected": String(i === this.active) },
            el("div", { class: "r-main" }, el("div", { class: "r-head" }, el("span", { class: "r-name", text: item.name }), el("span", { class: "r-kind", text: item.kind })), el("div", { class: "r-sub", text: info.sub })),
            info.swatch
              ? el("span", { class: "swatch", title: info.swatch.title, style: `background:${info.swatch.colour};color:${info.swatch.ink}`, text: info.swatch.text })
              : null,
          );
          // pick on mousedown so the input's blur doesn't close the list first
          li.addEventListener("mousedown", (e) => {
            e.preventDefault();
            this.pick(item);
          });
          li.addEventListener("mousemove", () => this.setActive(i));
          return li;
        }),
      );
    }
    this.list.hidden = false;
    this.input.setAttribute("aria-expanded", "true");
    this.input.setAttribute("aria-activedescendant", this.active >= 0 ? `search-opt-${this.active}` : "");
  }

  private setActive(i: number) {
    if (i === this.active) return;
    this.active = i;
    this.list.querySelectorAll("[role=option]").forEach((li, k) => li.setAttribute("aria-selected", String(k === i)));
    this.input.setAttribute("aria-activedescendant", `search-opt-${i}`);
    this.list.querySelector(`#search-opt-${i}`)?.scrollIntoView({ block: "nearest" });
  }

  private onKey(e: KeyboardEvent) {
    const n = this.results.length;
    if (e.key === "ArrowDown" && n) {
      e.preventDefault();
      if (this.list.hidden) this.render();
      this.setActive((this.active + 1) % n);
    } else if (e.key === "ArrowUp" && n) {
      e.preventDefault();
      this.setActive((this.active - 1 + n) % n);
    } else if (e.key === "Enter" && this.active >= 0 && !this.list.hidden) {
      e.preventDefault();
      this.pick(this.results[this.active]);
    } else if (e.key === "Escape") {
      if (!this.list.hidden) this.close();
      else this.input.blur();
    }
  }

  private pick(item: SearchItem) {
    this.input.value = item.name;
    this.clear.hidden = false;
    this.close();
    this.input.blur();
    this.handlers.onPick(item);
  }

  private close() {
    this.list.hidden = true;
    this.input.setAttribute("aria-expanded", "false");
    this.input.removeAttribute("aria-activedescendant");
  }
}
