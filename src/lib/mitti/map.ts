import type { ChoiceOption, TemplateField } from "@/lib/field-types";
import { parseCsv } from "./csv";
import type { ImportPlan, LegacyAudit, LegacyCustomer, LegacyResponse, LegacyTemplate } from "./types";

// Turns Mitti's CSV export (one file per template, one row per inspection, one column per question) into portal data:
// templates, customers (one per site address), and audits with every answer kept.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const META = new Set(["auditID", "auditName", "templateID", "templateName", "author", "owner"]);
const ISO = /^\d{4}-\d{2}-\d{2}T/;
const NUMBER = /^-?\d+(\.\d+)?$/;

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const cleanName = (s: string) => clean(s).replace(/[.\s]+$/, "");

// "Equipment Baseline Report_Energized ... Equipment _1_Equipment Name" -> "Equipment Baseline Report › Energized ... Equipment #1 › Equipment Name"
export function labelFor(header: string): { label: string; plain: string; last: string; notes: boolean } {
  let h = header;
  let notes = false;
  if (h.endsWith("_notes")) {
    notes = true;
    h = h.slice(0, -6);
  }
  const names: string[] = [];
  for (const raw of h.split("_")) {
    const p = raw.trim();
    if (p === "" || UUID.test(p)) continue; // unnamed sub-sections carry no name
    if (/^\d+$/.test(p) && names.length > 0) {
      const i = names.length - 1;
      names[i] += names[i].includes(" #") ? `.${p}` : ` #${p}`; // which entry of a repeated section
      continue;
    }
    names.push(p);
  }
  const label = names.join(" › ") + (notes ? " (notes)" : "");
  const plain = names.map((n) => n.replace(/ #\d+(\.\d+)*$/, "")).join(" › ");
  const last = (names[names.length - 1] ?? "").replace(/ #\d+(\.\d+)*$/, "");
  return { label, plain, last, notes };
}

// ---- Customers: one per site address ----------------------------------------

const SUFFIX: Record<string, string> = {
  dr: "drive", drive: "drive", rd: "road", road: "road", st: "street", street: "street", ave: "avenue", av: "avenue", avenue: "avenue",
  blvd: "boulevard", boulevard: "boulevard", ln: "lane", lane: "lane", ct: "court", court: "court", pkwy: "parkway", parkway: "parkway",
  hwy: "highway", highway: "highway", cir: "circle", circle: "circle", pl: "place", place: "place", way: "way", trl: "trail", trail: "trail",
  n: "north", s: "south", e: "east", w: "west", north: "north", south: "south", east: "east", west: "west",
};

export function parseAddress(raw: string): { street: string; city: string; state: string; zip: string } | null {
  if (!raw) return null;
  const text = raw
    .replace(/\(\s*-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?\s*\)\s*$/, "") // the "(lat, lng)" line Mitti adds
    .replace(/\b(USA|United States( of America)?)\b/gi, "")
    .trim();
  if (!text) return null;
  const segments = text.split(/[\n,]+/).map(clean).filter(Boolean);
  if (segments.length === 0) return null;
  const joined = segments.join(", ");
  const zip = (joined.match(/\b(\d{5})(?:-\d{4})?\b/g) ?? []).pop()?.slice(0, 5) ?? "";
  const stateMatch = joined.match(/\b([A-Z]{2})\b[,\s]*(?:\d{5})?\s*$/) ?? joined.match(/\b([A-Z]{2})\b(?=[,\s]*\d{5})/);
  const state = stateMatch?.[1] ?? "";
  const street = segments[0];
  // The city is the segment before the one holding the state/zip; "Mascot TN 37806" keeps it in the same segment.
  let city = "";
  if (segments.length > 1) {
    const second = segments[1];
    const cleaned = clean(second.replace(/\b[A-Z]{2}\b/, "").replace(/\b\d{5}(-\d{4})?\b/, ""));
    city = cleaned && !/^\d+$/.test(cleaned) ? cleaned : "";
  }
  return { street, city, state, zip };
}

export function customerKey(a: { street: string; city: string; zip: string; state: string }): string {
  const street = a.street
    .toLowerCase()
    .replace(/[.,#]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => SUFFIX[w] ?? w)
    .join(" ");
  const place = a.zip || a.city.toLowerCase();
  return `${street}|${place}|${a.state.toLowerCase()}`;
}

// ---- Scoring (only from answers that clearly mean good/bad, on the portal's own 100/60/0 scale) ----

const SCORE_RULES: { question: RegExp; score: (v: string) => number | null; critical?: (v: string) => boolean }[] = [
  { question: /^overall equipment condition$/i, score: (v) => (/^good/i.test(v) ? 100 : /^fair/i.test(v) ? 60 : /^poor/i.test(v) ? 0 : null) },
  { question: /^nec code violations/i, score: (v) => (/^non/i.test(v) ? 0 : /^compliant/i.test(v) ? 100 : null) },
  { question: /^electrical reliability and sustainability notes$/i, score: (v) => (/^at risk/i.test(v) ? 0 : /^(safe|normal)/i.test(v) ? 100 : null) },
  {
    question: /^infrared the[r]?e?mal status$/i,
    score: (v) => (/normal/i.test(v) ? 100 : /alert/i.test(v) ? 60 : /(severe|critical)/i.test(v) ? 0 : null),
    critical: (v) => /critical/i.test(v),
  },
  { question: /^arc flash labels installed/i, score: (v) => (/^yes/i.test(v) ? 100 : /^no\b/i.test(v) ? 0 : null) },
];

function scoreOf(answers: { last: string; value: string }[]): { score: number; criticalFail: boolean; basis: "derived" | "none" } {
  const points: number[] = [];
  let critical = false;
  for (const a of answers) {
    for (const rule of SCORE_RULES) {
      if (!rule.question.test(a.last)) continue;
      const s = rule.score(a.value);
      if (s !== null) points.push(s);
      if (rule.critical?.(a.value)) critical = true;
    }
  }
  if (points.length === 0) return { score: 100, criticalFail: false, basis: "none" };
  return { score: Math.round(points.reduce((n, p) => n + p, 0) / points.length), criticalFail: critical, basis: "derived" };
}

// ---- Dates ------------------------------------------------------------------

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function dateFrom(row: Record<string, string>): string | null {
  const conducted = row["Title Page_Conducted on"] || row["Title Page_Date:"] || row["Title Page_Date"];
  if (conducted && ISO.test(conducted)) return conducted;
  const m = (row.auditName ?? "").match(/^(\d{1,2}) ([A-Za-z]{3})[a-z]* (\d{4})/);
  if (m) {
    const mi = MONTHS.indexOf(m[2].toLowerCase());
    if (mi >= 0) return new Date(Date.UTC(Number(m[3]), mi, Number(m[1]), 12)).toISOString();
  }
  if (conducted) {
    const t = Date.parse(conducted);
    if (!Number.isNaN(t)) return new Date(t).toISOString();
  }
  return null;
}

// ---- The whole plan ---------------------------------------------------------

export function buildPlan(files: { name: string; text: string }[]): ImportPlan {
  const problems: string[] = [];
  const templateAgg = new Map<string, { name: string; questions: Map<string, string[]> }>();
  const customerAgg = new Map<string, LegacyCustomer>();
  const audits: Omit<LegacyAudit, "docNumber">[] = [];
  const seen = new Set<string>();

  for (const file of files) {
    const rows = parseCsv(file.text);
    if (rows.length < 2) {
      problems.push(`${file.name}: no inspections found`);
      continue;
    }
    const header = rows[0];
    if (!header.includes("auditID") || !header.includes("templateName")) {
      problems.push(`${file.name}: this isn't a Mitti inspections export (missing auditID/templateName)`);
      continue;
    }
    const meta = header.map((h) => (META.has(h) ? null : labelFor(h)));

    for (const cells of rows.slice(1)) {
      if (cells.length < 4) continue;
      const row: Record<string, string> = {};
      header.forEach((h, i) => {
        if (cells[i]) row[h] = cells[i];
      });
      const externalId = row.auditID;
      if (!externalId) continue;
      if (seen.has(externalId)) continue; // the same inspection in two files
      seen.add(externalId);

      const templateKey = row.templateID || row.templateName;
      const templateName = cleanName(row.templateName ?? "Imported inspection");
      const tpl = templateAgg.get(templateKey) ?? { name: templateName, questions: new Map<string, string[]>() };
      templateAgg.set(templateKey, tpl);

      const responses: LegacyResponse[] = [];
      const scored: { last: string; value: string }[] = [];
      header.forEach((h, i) => {
        const m = meta[i];
        const v = cells[i];
        if (!m || !v || !v.trim()) return;
        const value = v.trim();
        const type: LegacyResponse["type"] = ISO.test(value) ? "date" : NUMBER.test(value) ? "number" : "text";
        responses.push({ label: m.label, type, value: type === "date" ? value.slice(0, 10) : value });
        if (!m.notes) {
          scored.push({ last: m.last, value });
          const list = tpl.questions.get(m.plain) ?? [];
          if (list.length < 400) list.push(value);
          tpl.questions.set(m.plain, list);
        }
      });

      // The customer: the inspection's site address.
      const addrRaw = row["Title Page_Location"] || row["Title Page_Location:"] || row["Title Page_Location of Machine:"] || "";
      const addr = parseAddress(addrRaw);
      let key = "unknown";
      if (addr && addr.street) {
        key = customerKey(addr);
        if (!customerAgg.has(key)) {
          customerAgg.set(key, { key, name: [addr.street, addr.city].filter(Boolean).join(", "), site: addr.street, city: addr.city, state: addr.state, zip: addr.zip, audits: 0 });
        }
      } else if (!customerAgg.has(key)) {
        customerAgg.set(key, { key, name: "Unknown site (imported from Mitti)", site: "", city: "", state: "", zip: "", audits: 0 });
      }
      customerAgg.get(key)!.audits++;

      const date = dateFrom(row);
      if (!date) problems.push(`${externalId}: no date found, the import date is used`);
      const sc = scoreOf(scored);
      audits.push({
        externalId,
        name: clean(row.auditName ?? ""),
        templateKey,
        templateName,
        customerKey: key,
        date: date ?? new Date().toISOString(),
        responses,
        score: sc.score,
        criticalFail: sc.criticalFail,
        scoreBasis: sc.basis,
        notes: `Imported from Mitti. Original inspection: ${clean(row.auditName ?? "")} (${externalId}).`,
      });
    }
  }

  // Templates: every question seen, typed from its answers.
  const templates: LegacyTemplate[] = [];
  const usedNames = new Map<string, number>();
  for (const [key, tpl] of templateAgg) {
    let n = 0;
    const idBase = `mitti-${key.replace(/^template_/, "").slice(0, 8)}`; // identifies this template if the import is run again
    const fields: TemplateField[] = [];
    for (const [question, values] of tpl.questions) {
      const distinct = new Map<string, number>();
      for (const v of values) distinct.set(v, (distinct.get(v) ?? 0) + 1);
      const numeric = values.filter((v) => NUMBER.test(v)).length / values.length;
      const dates = values.filter((v) => ISO.test(v)).length / values.length;
      const maxLen = Math.max(...values.map((v) => v.length));
      let field: TemplateField = { id: `${idBase}-${n++}`, label: question.slice(0, 250), type: "text", required: false };
      if (dates >= 0.9) field = { ...field, type: "date" };
      else if (numeric >= 0.9) field = { ...field, type: "number" };
      else if (distinct.size <= 12 && values.length >= 3 && maxLen <= 40) {
        const options: ChoiceOption[] = [...distinct.entries()].sort((a, b) => b[1] - a[1]).map(([label]) => ({ label, score: null, fail: false }));
        field = { ...field, type: "choice", options };
      }
      fields.push(field);
    }
    if (fields.length === 0) fields.push({ id: `${idBase}-${n++}`, label: "Notes", type: "text", required: false });
    // Two Mitti templates can share a name; the later one is numbered so they can be told apart.
    const seenBefore = usedNames.get(tpl.name.toLowerCase()) ?? 0;
    usedNames.set(tpl.name.toLowerCase(), seenBefore + 1);
    templates.push({ key, name: seenBefore === 0 ? tpl.name : `${tpl.name} (${seenBefore + 1})`, fields });
  }

  // Old inspections numbered MIT-0001... in date order, so the numbers are stable if the same files are imported again.
  audits.sort((a, b) => a.date.localeCompare(b.date) || a.externalId.localeCompare(b.externalId));
  const numbered: LegacyAudit[] = audits.map((a, i) => ({ ...a, docNumber: `MIT-${String(i + 1).padStart(4, "0")}` }));

  return { templates, customers: [...customerAgg.values()].sort((a, b) => b.audits - a.audits), audits: numbered, problems };
}
