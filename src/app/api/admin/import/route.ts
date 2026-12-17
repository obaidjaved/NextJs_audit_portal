import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { audits, customers, templates, requests, RepoError } from "@/lib/repo";
import { wp } from "@/lib/wp/client";
import type { Customer } from "@/lib/repo-types";
import { logAdminAction } from "@/lib/admin-log";
import { templateFieldSchema } from "@/lib/validation/template";
import { PDF_MARK, findReportLink, reportLinkKind } from "@/lib/report-link";

// Admin-only endpoint behind the "Import from Mitti" page. It writes through the same repo functions the rest of the
// portal uses (so it works on both the Postgres and the WordPress backends), in small batches the page sends one at a time.
// Running it again is safe: templates, customers and audits that already exist are found and skipped, never duplicated.

export const maxDuration = 60;

const text = (max: number) => z.string().max(max);

const pdfUrl = z
  .string()
  .max(500)
  .refine((u) => reportLinkKind(u) === "wordpress", "Not a WordPress Media Library report link");
const docNumber = z.string().regex(/^MIT-\d{4,6}$/);

const bodySchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("existing") }),
  // Which of these inspections already have their original PDF attached (so a re-run never uploads twice).
  z.object({ op: z.literal("pdfStatus"), docNumbers: z.array(docNumber).max(40) }),
  // One-off clean-up of test records. Customers 1-17 are the pre-import test customers; leads are given by id.
  z.object({
    op: z.literal("removeTestRecords"),
    customerIds: z.array(z.string().regex(/^([1-9]|1[0-7])$/)).max(17).default([]),
    leadIds: z.array(z.string().regex(/^\d{1,4}$/)).max(60).default([]),
  }),
  z.object({ op: z.literal("pdfs"), items: z.array(z.object({ docNumber, url: pdfUrl })).max(40) }),
  z.object({
    op: z.literal("templates"),
    templates: z.array(z.object({ key: text(200), name: z.string().min(1).max(200), fields: z.array(templateFieldSchema).min(1).max(600) })).max(40),
  }),
  z.object({
    op: z.literal("customers"),
    customers: z.array(z.object({ key: text(300), name: z.string().min(1).max(250), site: text(250), city: text(120), state: text(40), zip: text(20) })).max(60),
  }),
  z.object({
    op: z.literal("audits"),
    audits: z
      .array(
        z.object({
          docNumber: z.string().regex(/^MIT-\d{4,6}$/),
          templateId: z.string().min(1).max(100),
          customerId: z.string().min(1).max(100),
          title: z.string().min(1).max(255),
          date: z.string().max(40),
          notes: text(2000),
          score: z.number().int().min(0).max(100),
          criticalFail: z.boolean(),
          responses: z.array(z.object({ label: text(600), type: z.enum(["text", "number", "date"]), value: text(20_000) })).max(6000),
        }),
      )
      .max(30),
  }),
]);

const idOf = (t: { fields: unknown }) => {
  const first = Array.isArray(t.fields) ? (t.fields[0] as { id?: unknown } | undefined) : undefined;
  const id = typeof first?.id === "string" ? first.id : "";
  const m = id.match(/^(mitti-[0-9a-z]+)-\d+$/i);
  return m ? m[1] : null;
};

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (session.user.role !== "ADMIN") return NextResponse.json({ error: "Only administrators can import." }, { status: 403 });

  let parsed;
  try {
    parsed = bodySchema.safeParse(await request.json());
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  if (!parsed.success) return NextResponse.json({ error: "Invalid data: " + parsed.error.issues[0]?.message }, { status: 400 });
  const body = parsed.data;
  const admin = session.user;

  try {
    if (body.op === "existing") {
      const [tpls, custs, auds] = await Promise.all([templates.list(), customers.list(), audits.list({ noResponses: true })]);
      return NextResponse.json({
        templates: tpls.length,
        customers: custs.length,
        importedAudits: auds.filter((a) => a.docNumber.startsWith("MIT-")).map((a) => a.docNumber),
      });
    }

    if (body.op === "removeTestRecords") {
      const results: { kind: "customer" | "lead"; id: string; status: string }[] = [];
      for (const id of body.customerIds) {
        try {
          await customers.remove(id);
          logAdminAction(admin, "customer.delete", { customerId: id, via: "import.cleanup" });
          results.push({ kind: "customer", id, status: "deleted" });
        } catch (err) {
          results.push({ kind: "customer", id, status: err instanceof RepoError ? `blocked (${err.status})` : "error" });
        }
      }
      for (const id of body.leadIds) {
        try {
          try {
            await requests.remove(id);
          } catch (err) {
            if (!(err instanceof RepoError) || err.status !== 409) throw err;
            // Converted lead: ask the plugin to remove just the lead record (plugin 1.13.1 and later).
            await wp(`/requests/${id}`, { method: "DELETE", query: { force: 1 }, userId: admin.id });
          }
          logAdminAction(admin, "lead.delete", { leadId: id, via: "import.cleanup" });
          results.push({ kind: "lead", id, status: "deleted" });
        } catch (err) {
          results.push({ kind: "lead", id, status: err instanceof RepoError ? (err.status === 404 ? "missing" : `blocked (${err.status})`) : "error" });
        }
      }
      return NextResponse.json({ results });
    }

    if (body.op === "pdfStatus" || body.op === "pdfs") {
      const idByDoc = new Map<string, string>();
      for (const a of await audits.list({ noResponses: true })) if (a.docNumber.startsWith("MIT-")) idByDoc.set(a.docNumber, a.id);

      if (body.op === "pdfStatus") {
        // have = already linked to a report in the WordPress Media Library; old = linked to an earlier copy elsewhere (Vercel Blob).
        const have: string[] = [];
        const old: string[] = [];
        const missing: string[] = [];
        for (const d of body.docNumbers) {
          const id = idByDoc.get(d);
          if (!id) {
            missing.push(d);
            continue;
          }
          const link = findReportLink((await audits.get(id))?.notes ?? "");
          if (link?.kind === "wordpress") have.push(d);
          else if (link) old.push(d);
        }
        return NextResponse.json({ have, old, missing });
      }

      const results: { docNumber: string; status: "attached" | "exists" | "error"; message?: string }[] = [];
      for (const it of body.items) {
        try {
          const id = idByDoc.get(it.docNumber);
          const a = id ? await audits.get(id) : null;
          if (!id || !a) {
            results.push({ docNumber: it.docNumber, status: "error", message: "No such imported inspection" });
            continue;
          }
          if (findReportLink(a.notes)?.kind === "wordpress") {
            results.push({ docNumber: it.docNumber, status: "exists" });
            continue;
          }
          // Any earlier report line (the Vercel copy) is replaced, so each inspection has exactly one.
          const rest = a.notes
            .split("\n")
            .filter((l) => !l.trim().startsWith(PDF_MARK))
            .join("\n")
            .trim();
          await audits.update(id, { notes: (rest ? rest + "\n" : "") + PDF_MARK + it.url });
          results.push({ docNumber: it.docNumber, status: "attached" });
        } catch (err) {
          results.push({ docNumber: it.docNumber, status: "error", message: err instanceof Error ? err.message : "Could not save" });
        }
      }
      logAdminAction(admin, "import.mitti.pdfs", { attached: results.filter((r) => r.status === "attached").length, total: results.length });
      return NextResponse.json({ results });
    }

    if (body.op === "templates") {
      const existing = new Map<string, string>(); // mitti id prefix -> template id
      for (const t of await templates.list()) {
        const k = idOf(t);
        if (k) existing.set(k, t.id);
      }
      const ids: Record<string, string> = {};
      let created = 0;
      for (const t of body.templates) {
        const prefix = idOf({ fields: t.fields });
        const found = prefix ? existing.get(prefix) : undefined;
        if (found) {
          ids[t.key] = found;
          continue;
        }
        const made = await templates.create({ name: t.name, category: "ELECTRICAL", fields: t.fields, approvalRequired: false, reportStyle: "MODERN" });
        ids[t.key] = made.id;
        created++;
      }
      logAdminAction(admin, "import.mitti.templates", { created, total: body.templates.length });
      return NextResponse.json({ ids, created });
    }

    if (body.op === "customers") {
      const norm = (c: { name: string; city?: string | null; state?: string | null }) => `${c.name}|${c.city ?? ""}|${c.state ?? ""}`.toLowerCase();
      const existing = new Map<string, Customer>();
      for (const c of await customers.list()) existing.set(norm(c), c);
      const ids: Record<string, string> = {};
      let created = 0;
      let settled = 0;
      for (const c of body.customers) {
        const found = existing.get(norm(c));
        if (found) {
          ids[c.key] = found.id;
          // A customer made by an earlier run of this import, still untouched, is brought in line: old work is finished and settled.
          if (found.progressStatus === "In progress" && found.paymentStatus === "None" && found.amountPaid === 0 && !found.assignedAuditorId && found.payments.length === 0) {
            await customers.update(found.id, { progressStatus: "Completed", paymentStatus: "Full Payment" });
            settled++;
          }
          continue;
        }
        // Old inspections are finished work, so these customers start Completed and settled. That keeps them out of the
        // "waiting for an auditor" and "waiting for payment" lists; no amounts are invented.
        const made = await customers.create({
          name: c.name,
          site: c.site || null,
          city: c.city || null,
          state: c.state || null,
          zip: c.zip || null,
          progressStatus: "Completed",
          paymentStatus: "Full Payment",
        });
        existing.set(norm(c), made);
        ids[c.key] = made.id;
        created++;
      }
      logAdminAction(admin, "import.mitti.customers", { created, settled, total: body.customers.length });
      return NextResponse.json({ ids, created, settled });
    }

    // audits
    const results: { docNumber: string; status: "created" | "exists" | "error"; message?: string }[] = [];
    for (const a of body.audits) {
      try {
        await audits.create({
          docNumber: a.docNumber,
          templateId: a.templateId,
          customerId: a.customerId,
          title: a.title,
          score: a.score,
          criticalFail: a.criticalFail,
          draft: false,
          pendingApproval: false,
          readyToSubmit: false,
          date: a.date,
          noInspector: true,
          responses: a.responses,
          notes: a.notes,
          photos: [],
          signature: null,
        });
        results.push({ docNumber: a.docNumber, status: "created" });
      } catch (err) {
        if (err instanceof RepoError && err.code === "duplicate_doc_number") results.push({ docNumber: a.docNumber, status: "exists" });
        else results.push({ docNumber: a.docNumber, status: "error", message: err instanceof Error ? err.message : "Could not save" });
      }
    }
    logAdminAction(admin, "import.mitti.audits", { created: results.filter((r) => r.status === "created").length, total: results.length });
    return NextResponse.json({ results });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Import failed" }, { status: 500 });
  }
}
