import type { TemplateField } from "@/lib/field-types";

// What the Mitti import works with. Everything here is plain data so the same code runs in the browser (the import page)
// and in tests.

export interface LegacyTemplate {
  key: string; // Mitti template id
  name: string;
  fields: TemplateField[];
}

export interface LegacyCustomer {
  key: string; // normalised address
  name: string;
  site: string;
  city: string;
  state: string;
  zip: string;
  audits: number;
}

export interface LegacyResponse {
  label: string;
  type: "text" | "number" | "date";
  value: string;
}

export interface LegacyAudit {
  externalId: string; // Mitti audit id
  docNumber: string; // MIT-0001 ...
  name: string; // the inspection's name in Mitti
  templateKey: string;
  templateName: string;
  customerKey: string;
  date: string; // ISO
  responses: LegacyResponse[];
  score: number;
  criticalFail: boolean;
  scoreBasis: "derived" | "none"; // "none": nothing scoreable, counted as 100
  notes: string;
}

export interface ImportPlan {
  templates: LegacyTemplate[];
  customers: LegacyCustomer[];
  audits: LegacyAudit[];
  problems: string[];
}
