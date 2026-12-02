/**
 * The TravelDesk text clean-up rules (doc 30 §3.7, owner decision D13): a
 * reviewed, tested rule file the N1 importer applies to supplier text before
 * it becomes a draft listing. A person reviews every draft afterwards; these
 * rules only remove the noise that would otherwise be fixed by hand on every
 * page.
 *
 *  - Title tags such as "(Russian-Speaking Guide)" move out of the title into
 *    a language fact, which the option name then carries.
 *  - Listed typos are fixed ("Ballon" → "Balloon").
 *  - Internal codes are dropped ("(Code: SIC-12)", "TD-1234", "#123").
 *  - Option names are built from facts ("Shared · 4 hours · hotel pickup"),
 *    never from TravelDesk's internal offer names.
 *  - Sales description and terms (plain text from `traveldesk.content.ts`)
 *    are split into the activity document's fields: the first sentence is
 *    the subtitle, an inclusions or exclusions section ("What's included:",
 *    "The price includes:", "Not included:" …) becomes those lists, every
 *    other paragraph is an "important info" item. The activity document has
 *    no free description field.
 *  - A list (version 2) runs from its heading over bullet lines (a bullet
 *    sign and a space), blank lines between them included. It ends at
 *    another heading, at a line that is not a bullet and follows a blank
 *    line (prose), at a line that opens a section of extras or notes
 *    ("Optional Extras", "Additional services", "For an additional fee, you
 *    can:", "Please note") or a footnote ("*Tickets are non-refundable"),
 *    blank line or not, or at the end of the text. Any other non-bullet line
 *    directly under the heading or the previous item is still an item
 *    (unbulleted lists, wrapped lines). An inclusion item that is wholly an
 *    exclusion ("Not included: …", "Hotel transfers not included") is moved
 *    to the exclusions; an item that only mentions one ("Entrance ticket
 *    (karting not included)") stays an inclusion as written.
 *  - Category: a pre-fill from a reviewed keyword table. Always confirmed by
 *    the editor at review (it is a pending field).
 *
 * Adding a rule: add it here with a test in
 * `src/server/suppliers/__tests__/traveldesk.listing-build.test.ts` ("text rules").
 *
 * Pure: no env, db, clock or logger.
 */

/**
 * Bumped when a rule changes what `describe` returns: the upkeep then rebuilds
 * a listing's unlocked inclusions, exclusions and important info once
 * (`traveldesk.upkeep.ts`, `rulesChanged`). 2: lists survive blank lines; more
 * headings.
 */
export const TEXT_RULES_VERSION = 2;

/** "(Russian-Speaking Guide)", "[Arabic speaking]", "- English Guide" at the end. */
const LANGUAGE_TAG = /\s*[([]\s*([A-Za-z]{3,20})(?:[\s-]*speaking)?(?:\s+guide)?\s*[)\]]|\s+[-–]\s+([A-Za-z]{3,20})[\s-]*speaking(?:\s+guide)?\s*$/gi;

/** Languages a tag may name; anything else stays in the title for the editor. */
export const KNOWN_LANGUAGES = Object.freeze([
  "Arabic", "Chinese", "English", "French", "German", "Hindi", "Italian", "Japanese", "Korean", "Mandarin", "Persian", "Portuguese", "Russian", "Spanish", "Turkish", "Urdu",
]);

/** [wrong, right]; whole words, case of the first letter kept. */
export const TYPO_FIXES: readonly (readonly [string, string])[] = Object.freeze([
  ["Ballon", "Balloon"],
  ["Ballooon", "Balloon"],
  ["Safary", "Safari"],
  ["Crusie", "Cruise"],
  ["Dinnner", "Dinner"],
  ["Abudhabi", "Abu Dhabi"],
  ["Burj Khalifah", "Burj Khalifa"],
]);

/** Internal reference codes. Each match is removed with the space before it. */
export const INTERNAL_CODE_PATTERNS: readonly RegExp[] = Object.freeze([
  /\s*[([]\s*(?:code|ref|id|sku)\s*[:#]?\s*[\w-]+\s*[)\]]/gi,
  /\s*\b(?:TD|TDK|TRV)[-_ ]?\d{2,}\b/g,
  /\s+#\d{1,8}\b/g,
]);

/** Category pre-fill: the first rule whose pattern matches the tour name or a TravelDesk category name wins. */
export const CATEGORY_RULES: readonly { pattern: RegExp; categorySlug: string }[] = Object.freeze([
  { pattern: /\b(desert|safari|dune|quad bik|buggy|camel)/i, categorySlug: "desert-safari" },
  { pattern: /\b(dhow|cruise|yacht|boat|marina sail|catamaran)/i, categorySlug: "cruises-yachts" },
  { pattern: /\b(theme park|ferrari world|warner|legoland|img worlds|motiongate|water ?park|aquaventure|wild wadi)/i, categorySlug: "theme-parks" },
  { pattern: /\b(jet ?ski|kayak|parasail|diving|snorkel|flyboard|fishing|paddle)/i, categorySlug: "water-activities" },
  { pattern: /\b(balloon|helicopter|seaplane|sky ?dive|limousine)/i, categorySlug: "luxury-experiences" },
  { pattern: /\b(city tour|sightseeing|abu dhabi|sharjah|ajman|fujairah|ras al khaimah|mosque|old dubai|heritage)/i, categorySlug: "dubai-city-tours" },
  { pattern: /\b(burj|frame|aquarium|museum|observation|sky ?view|garden|zoo|ticket)/i, categorySlug: "dubai-attractions" },
]);

/** Used when no rule matches; the editor confirms the category at review either way. */
export const FALLBACK_CATEGORY = "dubai-attractions";

const collapse = (s: string) => s.replace(/\s+/g, " ").trim();

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function fixTypos(s: string): string {
  let out = s;
  for (const [wrong, right] of TYPO_FIXES) {
    out = out.replace(new RegExp(`\\b${escapeRe(wrong)}\\b`, "gi"), (m) => (m.charAt(0) === m.charAt(0).toLowerCase() ? right.toLowerCase() : right));
  }
  return out;
}

function dropCodes(s: string): string {
  let out = s;
  for (const p of INTERNAL_CODE_PATTERNS) out = out.replace(new RegExp(p.source, p.flags), "");
  return out;
}

function titleCaseLanguage(word: string): string | null {
  const w = word.toLowerCase();
  return KNOWN_LANGUAGES.find((l) => l.toLowerCase() === w) ?? null;
}

/** A supplier tour or offer name → a clean title and the languages its tags named. */
export function cleanTitle(raw: string | null | undefined, maxChars = 120): { title: string; languages: string[] } {
  const languages: string[] = [];
  // Collapse first, so no pattern runs over a long whitespace run (review 106 N1-22).
  let s = collapse(dropCodes(collapse(raw ?? "")));
  s = s.replace(new RegExp(LANGUAGE_TAG.source, LANGUAGE_TAG.flags), (m, a?: string, b?: string) => {
    const lang = titleCaseLanguage(a ?? b ?? "");
    if (!lang) return m;
    if (!languages.includes(lang)) languages.push(lang);
    return "";
  });
  s = collapse(fixTypos(s)).replace(/[\s,;:–-]+$/, "");
  if (s.length > maxChars) s = `${s.slice(0, maxChars - 1).trimEnd()}…`;
  return { title: s, languages };
}

/** Clean free text (descriptions, terms, FAQ answers): typos and internal codes, per line. */
export function cleanText(raw: string | null | undefined): string {
  return (raw ?? "")
    .split("\n")
    .map((line) => fixTypos(dropCodes(line.replace(/[ \t]+/g, " "))).replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The facts an option name is built from. */
export interface OptionFacts {
  isPrivate: boolean;
  durationHours: number | null;
  pickup: boolean;
  ticket: boolean;
  languages: string[];
  startTimes: string[];
}

/**
 * "Shared · 4 hours · hotel pickup". Names within one listing are made
 * distinct: the start time is added where two names agree, then a number.
 */
export function optionNames(facts: OptionFacts[]): string[] {
  const base = facts.map((f) => {
    const parts = [f.isPrivate ? "Private" : "Shared"];
    if (f.durationHours && f.durationHours > 0) parts.push(`${f.durationHours} hour${f.durationHours === 1 ? "" : "s"}`);
    if (f.ticket) parts.push("ticket");
    else parts.push(f.pickup ? "hotel pickup" : "meet at the venue");
    for (const l of f.languages) parts.push(`${l}-speaking guide`);
    return parts.join(" · ");
  });
  const withTimes = base.map((n, i) => {
    const firstStart = facts[i]?.startTimes[0];
    return base.filter((x) => x === n).length > 1 && firstStart !== undefined ? `${n} · from ${firstStart}` : n;
  });
  const seen = new Map<string, number>();
  return withTimes.map((n) => {
    const k = (seen.get(n) ?? 0) + 1;
    seen.set(n, k);
    const named = k === 1 ? n : `${n} · option ${k}`;
    return named.length > 80 ? `${named.slice(0, 79).trimEnd()}…` : named;
  });
}

// Whole line, any case, optional colon, straight or curly apostrophe.
const INCLUDE_HEAD = /^(?:(?:tour )?inclusions?|what(?:['’]?s| is) included|includes?|included|(?:the )?price includes?|included in the price)\s*:?\s*$/i;
const EXCLUDE_HEAD = /^(?:(?:tour )?exclusions?|what(?:['’]?s| is) not included|not included|excludes?|(?:the )?price (?:does not|doesn['’]t) include|not included in the price)\s*:?\s*$/i;
const OTHER_HEAD = /^[A-Z][A-Za-z'’ &/-]{2,40}:\s*$/;
const BULLET = /^[•*·-]\s*/;
/** In a list, a bullet is a bullet sign followed by a space (or nothing: an empty bullet, skipped). */
const LIST_BULLET = /^[•*·-](?:\s|$)/;
/** Ends a list even directly under an item: a section of extras or notes, or a bullet sign without a space ("*footnote", "---"). */
const LIST_STOP = /^(?:(?:optional|additional|extras?|important|please note|notes?)\b|for an additional fee\b|at (?:an )?(?:extra|additional) cost\b|[•*·-](?!\s))/i;
const NOT_INCLUDED_HEAD = /^not included\b/i;
const NOT_INCLUDED_TAIL = /\s+(?:(?:is|are)\s+)?not included\.?$/i;

function cap(s: string, max: number) {
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

function firstSentence(text: string): string {
  const flat = collapse(text);
  return cap(/^(.{20,200}?[.!?])(\s|$)/.exec(flat)?.[1] ?? flat, 200);
}

/** Sales description and terms (plain text) → the activity document's text fields. */
export function describe(salesDescription: string, terms: string): { subtitle: string; inclusions: string[]; exclusions: string[]; importantInfo: string[] } {
  const inclusions: string[] = [];
  const exclusions: string[] = [];
  const paragraphs: string[] = [];
  // Exact duplicates are dropped (the page keys list items by their text).
  const add = (list: string[], text: string) => {
    const item = cap(text, 300);
    if (item && !list.some((x) => x.toLowerCase() === item.toLowerCase())) list.push(item);
  };
  const addItem = (mode: "inc" | "exc", text: string) => {
    if (mode === "exc") return add(exclusions, text);
    // Under an inclusions heading, an item that is wholly an exclusion moves: "Not included: souvenirs" as written,
    // "Pick up and drop off not included" without the words. One that only mentions an exclusion inside a clause
    // ("Entrance ticket (karting not included).", "Tickets, drinks not included") stays an inclusion, unchanged.
    if (NOT_INCLUDED_HEAD.test(text)) return add(exclusions, text);
    const tail = NOT_INCLUDED_TAIL.exec(text);
    const short = tail ? text.slice(0, tail.index).trim() : "";
    if (short.length >= 3 && !/[,;:()[\]]/.test(short)) return add(exclusions, short);
    add(inclusions, text);
  };
  const walk = (text: string) => {
    let mode: "body" | "inc" | "exc" = "body";
    // In a list: a blank line was seen since the heading or the last item.
    let gap = false;
    let para: string[] = [];
    const flush = () => {
      if (para.length) paragraphs.push(collapse(para.join(" ")));
      para = [];
    };
    for (const raw of cleanText(text).split("\n")) {
      const line = raw.trim();
      if (!line) {
        flush();
        if (mode !== "body") gap = true;
        continue;
      }
      if (INCLUDE_HEAD.test(line) || EXCLUDE_HEAD.test(line)) {
        flush();
        mode = INCLUDE_HEAD.test(line) ? "inc" : "exc";
        gap = false;
        continue;
      }
      if (mode !== "body") {
        // A bullet is an item; so is a plain line directly under the heading or the previous item. Another heading, a
        // section of extras or notes, a footnote, or a plain line after a blank one ends the list and is body text.
        if (LIST_BULLET.test(line) || (!gap && !OTHER_HEAD.test(line) && !LIST_STOP.test(line))) {
          addItem(mode, line.replace(BULLET, ""));
          gap = false;
          continue;
        }
        mode = "body";
      }
      if (/^[•*·-]\s/.test(line)) {
        flush();
        paragraphs.push(line.replace(BULLET, ""));
      } else para.push(line);
    }
    flush();
  };
  walk(salesDescription);
  const descriptionParas = paragraphs.length;
  walk(terms);
  const [firstParagraph] = paragraphs;
  const subtitle = firstParagraph !== undefined ? firstSentence(firstParagraph) : "";
  // The subtitle's own sentence is not repeated as an info item when it was the whole first paragraph.
  const info = paragraphs.filter((p, i) => !(i === 0 && descriptionParas > 0 && collapse(p) === subtitle)).map((p) => cap(p, 600));
  return { subtitle, inclusions: inclusions.slice(0, 30), exclusions: exclusions.slice(0, 30), importantInfo: info.slice(0, 26) };
}

/** Category pre-fill from the tour name and TravelDesk's category names. */
export function categoryFor(tourName: string, supplierCategories: readonly string[], known: ReadonlySet<string>): string {
  const hay = [tourName, ...supplierCategories].join(" | ");
  for (const r of CATEGORY_RULES) if (r.pattern.test(hay) && known.has(r.categorySlug)) return r.categorySlug;
  return known.has(FALLBACK_CATEGORY) ? FALLBACK_CATEGORY : ([...known][0] ?? FALLBACK_CATEGORY);
}

/** Bit order of TravelDesk DaysOfWeek (`isOfferedOn`): Monday 1 … Sunday 64. */
const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/**
 * TravelDesk `daysOffered` bit mask (Monday 1 … Sunday 64, as `isOfferedOn` reads it; 0 or
 * all bits = every day) → the "important info" line, or null for every day.
 * The activity document has no day field; the date picker relies on live
 * availability (doc 30 §3.4).
 */
export function daysLine(masks: readonly number[]): string | null {
  const every = (m: number) => m === 0 || (m & 127) === 127;
  if (masks.length === 0 || masks.every(every)) return null;
  const union = masks.reduce((a, m) => a | (every(m) ? 127 : m), 0);
  if ((union & 127) === 127) return "Some options run on selected days only; the calendar shows the days each option runs.";
  const days = DAY_NAMES.filter((_, i) => union & (1 << i));
  return `Runs on ${days.join(", ")} only.`;
}
