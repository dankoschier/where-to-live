import { el } from "./dom";
import { fmtInt } from "./metrics";
import { rampColour, type MapTheme } from "./theme";

type Grades = [string, string][];

export interface SchoolDetail {
  name: string;
  phase: string | null;
  type: string | null;
  ages: string | null;
  gender: string | null;
  admissions: string | null;
  faith: string | null;
  sixth_form: boolean | null;
  pupils: number | null;
  capacity: number | null;
  fsm: number | null;
  website: string | null;
  address: string | null;
  borough: string | null;
  ofsted_headline: string | null;
  ofsted: {
    report_card: { date: string | null; grades: Grades; safeguarding: string | null } | null;
    graded: { date: string | null; overall: string | null; grades: Grades; safeguarding: string | null } | null;
    ungraded: { date: string | null; outcome: string } | null;
    concern: string | null;
    trust: string | null;
  } | null;
  a8: number | null;
  em95: number | null;
  lon: number;
  lat: number;
}

export interface SchoolDetails {
  ks4_year: string | null;
  schools: Record<string, SchoolDetail>;
}

let cache: Promise<SchoolDetails> | null = null;

/** Loaded the first time a school is opened (it's the largest data file and most visits never need it). */
export function loadSchoolDetails(): Promise<SchoolDetails> {
  cache ??= fetch(`${import.meta.env.BASE_URL}data/school_details.json`).then((r) => {
    if (!r.ok) throw new Error(`School details unavailable (${r.status}). Run "make search".`);
    return r.json() as Promise<SchoolDetails>;
  });
  cache.catch(() => (cache = null));
  return cache;
}

/** London-wide averages, for context next to a school's results. */
export function londonAverages(d: SchoolDetails): { a8: number | null; em95: number | null } {
  const mean = (xs: (number | null)[]) => {
    const v = xs.filter((x): x is number => x != null);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  };
  const all = Object.values(d.schools);
  return { a8: mean(all.map((s) => s.a8)), em95: mean(all.map((s) => s.em95)) };
}

// grade -> position on the colour scale (1 = best), so grades wear the same colours as the map
const REPORT_CARD_SCALE: Record<string, number> = {
  Exceptional: 1,
  "Strong standard": 0.75,
  "Expected standard": 0.5,
  "Needs attention": 0.25,
  "Urgent improvement": 0,
};
const OLD_SCALE: Record<string, number> = { Outstanding: 1, Good: 0.67, "Requires improvement": 0.33, Inadequate: 0 };

const monthYear = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString("en-GB", { month: "long", year: "numeric" }) : null;

export interface SchoolCardContext {
  theme: MapTheme;
  /** the station card this was opened from, if any */
  back: { label: string; onBack: () => void } | null;
  onClose: () => void;
  /** stations whose walk reaches the school, best first */
  stations: { id: number; name: string; score: string; colour: string; ink: string }[];
  onStation: (id: number) => void;
  london: { a8: number | null; em95: number | null };
  ks4Year: string | null;
  walkMinutes: number;
}

/** Small "opens in a new tab" icon: a box with an arrow leaving its corner. */
function externalIcon(): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  for (const d of ["M14 4h6v6", "M20 4l-9 9", "M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"]) {
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

function gradeList(grades: Grades, scale: Record<string, number>, theme: MapTheme) {
  return el(
    "ul",
    { class: "grades" },
    ...grades.map(([area, grade]) =>
      el(
        "li",
        {},
        el("span", { text: area }),
        el("span", { class: "grade" }, el("i", { style: `background:${rampColour(theme.ramp, scale[grade] ?? 0.5)}` }), grade),
      ),
    ),
  );
}

function ofstedBlock(d: SchoolDetail, theme: MapTheme): HTMLElement {
  const o = d.ofsted;
  const block = el("section", { class: "school-section" }, el("h3", { text: "Ofsted" }));
  if (!o || (!o.report_card && !o.graded && !o.ungraded)) {
    block.append(el("p", { class: "school-note", text: "No inspection on record yet. New schools are usually inspected within their first few years." }));
    return block;
  }
  if (o.concern) block.append(el("p", { class: "school-warning", text: `Currently in ${o.concern.toLowerCase()}.` }));

  if (o.report_card) {
    block.append(
      el("p", { class: "school-headline" }, el("strong", { text: "Report card" }), ` published ${monthYear(o.report_card.date) ?? "recently"}`),
      gradeList(o.report_card.grades, REPORT_CARD_SCALE, theme),
    );
    if (o.report_card.safeguarding) block.append(el("p", { class: "school-note", text: `Safeguarding standards ${o.report_card.safeguarding.toLowerCase()}.` }));
  }
  if (o.graded && o.report_card) {
    block.append(el("p", { class: "school-note", text: `Before that: ${o.graded.overall ?? "graded"} at the ${monthYear(o.graded.date) ?? "previous"} inspection.` }));
  } else if (o.graded) {
    const when = monthYear(o.graded.date);
    block.append(
      o.graded.overall
        ? el("p", { class: "school-headline" }, el("strong", { text: o.graded.overall }), when ? `, inspection published ${when}` : "")
        : el("p", { class: "school-headline" }, el("strong", { text: when ? `Inspected ${when}` : "Inspected" })),
    );
    if (!o.graded.overall) block.append(el("p", { class: "school-note", text: "Since September 2024 Ofsted no longer gives a single overall grade, only the grades below." }));
    if (o.graded.grades.length) block.append(gradeList(o.graded.grades, OLD_SCALE, theme));
    if (o.graded.safeguarding) block.append(el("p", { class: "school-note", text: o.graded.safeguarding === "Yes" ? "Safeguarding effective." : "Safeguarding not effective." }));
  }
  const later = o.ungraded && (!o.graded?.date || !o.ungraded.date || o.ungraded.date > o.graded.date);
  if (o.ungraded && later && !o.report_card) {
    block.append(el("p", { class: "school-note", text: `Follow-up visit${o.ungraded.date ? ` in ${monthYear(o.ungraded.date)}` : ""}: ${o.ungraded.outcome.replace(/ - S5 Next$/, "").toLowerCase()}.` }));
  }
  return block;
}

function resultsBlock(d: SchoolDetail, ctx: SchoolCardContext): HTMLElement | null {
  if (d.a8 == null && d.em95 == null) return null;
  const rows: HTMLElement[] = [];
  const row = (label: string, value: string, avg: string | null, above: boolean | null) =>
    el(
      "div",
      { class: "result" },
      el("span", { class: "result-label", text: label }),
      el("strong", { text: value }),
      el("span", { class: "result-avg", text: avg ? `${above ? "Above" : "Below"} the London average of ${avg}` : "" }),
    );
  if (d.a8 != null) {
    const avg = ctx.london.a8;
    rows.push(row("Attainment 8", d.a8.toFixed(1), avg == null ? null : avg.toFixed(1), avg == null ? null : d.a8 >= avg));
  }
  if (d.em95 != null) {
    const avg = ctx.london.em95;
    rows.push(row("Grade 5+ in English and maths", `${Math.round(d.em95)}%`, avg == null ? null : `${Math.round(avg)}%`, avg == null ? null : d.em95 >= avg));
  }
  return el("section", { class: "school-section" }, el("h3", { text: `GCSE results${ctx.ks4Year ? `, ${ctx.ks4Year}` : ""}` }), ...rows);
}

export function renderSchool(root: HTMLElement, urn: string, d: SchoolDetail, ctx: SchoolCardContext) {
  const close = el("button", { type: "button", class: "close", "aria-label": "Close" });
  close.addEventListener("click", ctx.onClose);
  const nodes: (Node | null)[] = [close];

  if (ctx.back) {
    const back = el("button", { type: "button", class: "back", text: ctx.back.label });
    back.addEventListener("click", ctx.back.onBack);
    nodes.push(back);
  }

  const facts = [
    d.phase,
    d.ages && `Ages ${d.ages}`,
    d.gender && d.gender !== "Mixed" && d.gender !== "Not applicable" ? `${d.gender} only` : null,
    d.admissions === "Selective" ? "Selective" : null,
    d.sixth_form ? "Sixth form" : null,
    d.faith,
    d.type,
  ].filter((x): x is string => !!x);

  const size: string[] = [];
  if (d.pupils != null) size.push(`${fmtInt(d.pupils)} pupils${d.capacity ? ` (room for ${fmtInt(d.capacity)})` : ""}`);
  if (d.fsm != null) size.push(`${d.fsm.toFixed(0)}% eligible for free school meals`);

  const stations = ctx.stations.length
    ? el(
        "div",
        { class: "school-stations" },
        ...ctx.stations.map((s) => {
          const b = el("button", { type: "button", class: "station-chip" }, el("span", { class: "swatch", style: `background:${s.colour};color:${s.ink}`, text: s.score }), s.name);
          b.addEventListener("click", () => ctx.onStation(s.id));
          return b;
        }),
      )
    : el("p", { class: "school-note", text: `Not within a ${ctx.walkMinutes}-minute walk of any station shown.` });

  const link = (href: string, label: string) => {
    const a = el("a", { href, target: "_blank", rel: "noopener noreferrer", class: "ext-link", text: label });
    a.append(externalIcon());
    return a;
  };
  const links = el(
    "div",
    { class: "school-links" },
    link(`https://reports.ofsted.gov.uk/provider/21/${encodeURIComponent(urn)}`, "Ofsted reports"),
    link(`https://get-information-schools.service.gov.uk/Establishments/Establishment/Details/${encodeURIComponent(urn)}`, "GOV.UK profile"),
    d.website && /^https?:\/\//.test(d.website) ? link(d.website, "School website") : null,
  );

  nodes.push(
    el("h2", { text: d.name }),
    el("div", { class: "facts" }, ...facts.map((f) => el("span", { class: "fact", text: f }))),
    ofstedBlock(d, ctx.theme),
    resultsBlock(d, ctx),
    el(
      "section",
      { class: "school-section" },
      el("h3", { text: "The school" }),
      size.length ? el("p", { text: `${size.join(". ")}.` }) : null,
      d.ofsted?.trust ? el("p", { class: "school-note", text: `Part of ${d.ofsted.trust}.` }) : null,
      d.address ? el("p", { class: "school-note", text: d.borough ? `${d.address} (${d.borough})` : d.address }) : null,
    ),
    el("section", { class: "school-section" }, el("h3", { text: `Stations within a ${ctx.walkMinutes}-minute walk` }), stations),
    links,
  );
  root.replaceChildren(...nodes.filter((n): n is Node => n != null));
  root.hidden = false;
}
