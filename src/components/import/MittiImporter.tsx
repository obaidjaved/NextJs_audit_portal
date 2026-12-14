"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { buildPlan } from "@/lib/mitti/map";
import type { ImportPlan, LegacyAudit } from "@/lib/mitti/types";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function post<T>(body: unknown): Promise<T> {
  let last: Error | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch("/api/admin/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = (await res.json().catch(() => ({}))) as T & { error?: string };
      if (!res.ok) throw new Error(data.error || `The server answered ${res.status}`);
      return data;
    } catch (err) {
      last = err instanceof Error ? err : new Error("Request failed");
      if (attempt < 2) await sleep(1500 * (attempt + 1));
    }
  }
  throw last ?? new Error("Request failed");
}

type Progress = { phase: string; done: number; total: number; created: number; skipped: number; failed: number };

export function MittiImporter() {
  const [reading, setReading] = useState(false);
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [fileCount, setFileCount] = useState(0);
  const [pilot, setPilot] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [running, setRunning] = useState(false);
  const [finished, setFinished] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [log, setLog] = useState<string[]>([]);
  const cancel = useRef(false);

  const say = (line: string) => setLog((l) => [...l.slice(-40), line]);

  async function onFiles(files: FileList | null) {
    setPlan(null);
    setFinished(false);
    setReviewed(false);
    setErrors([]);
    setLog([]);
    if (!files || files.length === 0) return;
    setReading(true);
    try {
      const read = await Promise.all([...files].filter((f) => f.name.toLowerCase().endsWith(".csv")).map(async (f) => ({ name: f.name, text: await f.text() })));
      setFileCount(read.length);
      setPlan(buildPlan(read));
    } finally {
      setReading(false);
    }
  }

  const summary = useMemo(() => {
    if (!plan) return null;
    const status = { cleared: 0, marginal: 0, flagged: 0 };
    for (const a of plan.audits) {
      if (a.criticalFail || a.score < 70) status.flagged++;
      else if (a.score < 90) status.marginal++;
      else status.cleared++;
    }
    const perTemplate = new Map<string, number>();
    for (const a of plan.audits) perTemplate.set(a.templateKey, (perTemplate.get(a.templateKey) ?? 0) + 1);
    return { status, perTemplate, unscored: plan.audits.filter((a) => a.scoreBasis === "none").length };
  }, [plan]);

  async function run() {
    if (!plan) return;
    cancel.current = false;
    setRunning(true);
    setFinished(false);
    setErrors([]);
    setLog([]);
    const failures: string[] = [];
    let created = 0;
    let skipped = 0;
    let failed = 0;
    try {
      say("Checking what is already in the portal…");
      const existing = await post<{ importedAudits: string[] }>({ op: "existing" });
      const have = new Set(existing.importedAudits);

      // Which inspections to bring over (all that are missing, or a small pilot spread across the templates).
      let todo: LegacyAudit[] = plan.audits.filter((a) => !have.has(a.docNumber));
      skipped = plan.audits.length - todo.length;
      const limit = Number(pilot);
      if (pilot.trim() !== "" && Number.isFinite(limit) && limit > 0 && limit < todo.length) {
        const queues = new Map<string, LegacyAudit[]>();
        for (const a of todo) queues.set(a.templateKey, [...(queues.get(a.templateKey) ?? []), a]);
        const pick: LegacyAudit[] = [];
        while (pick.length < limit && [...queues.values()].some((q) => q.length)) {
          for (const q of queues.values()) if (q.length && pick.length < limit) pick.push(q.shift()!);
        }
        todo = pick;
        say(`Pilot: importing ${todo.length} inspections.`);
      }

      const tplKeys = new Set(todo.map((a) => a.templateKey));
      const custKeys = new Set(todo.map((a) => a.customerKey));
      const total = todo.length;
      setProgress({ phase: "Forms (templates)", done: 0, total, created, skipped, failed });

      const templateIds: Record<string, string> = {};
      const wantedTemplates = plan.templates.filter((t) => tplKeys.has(t.key));
      for (let i = 0; i < wantedTemplates.length; i += 4) {
        if (cancel.current) throw new Error("Stopped.");
        const chunk = wantedTemplates.slice(i, i + 4);
        const r = await post<{ ids: Record<string, string> }>({ op: "templates", templates: chunk });
        Object.assign(templateIds, r.ids);
        say(`Forms: ${Math.min(i + 4, wantedTemplates.length)} of ${wantedTemplates.length}`);
      }

      setProgress({ phase: "Customers (sites)", done: 0, total, created, skipped, failed });
      const customerIds: Record<string, string> = {};
      const wantedCustomers = plan.customers.filter((c) => custKeys.has(c.key));
      for (let i = 0; i < wantedCustomers.length; i += 10) {
        if (cancel.current) throw new Error("Stopped.");
        const chunk = wantedCustomers.slice(i, i + 10).map(({ key, name, site, city, state, zip }) => ({ key, name, site, city, state, zip }));
        const r = await post<{ ids: Record<string, string> }>({ op: "customers", customers: chunk });
        Object.assign(customerIds, r.ids);
        say(`Customers: ${Math.min(i + 10, wantedCustomers.length)} of ${wantedCustomers.length}`);
      }

      const titleOf = new Map(plan.templates.map((t) => [t.key, t.name]));
      let done = 0;
      let batch: LegacyAudit[] = [];
      let batchBytes = 0;
      const flush = async () => {
        if (batch.length === 0) return;
        const payload = batch.map((a) => ({
          docNumber: a.docNumber,
          templateId: templateIds[a.templateKey],
          customerId: customerIds[a.customerKey],
          title: titleOf.get(a.templateKey) ?? a.templateName,
          date: a.date,
          notes: a.notes,
          score: a.score,
          criticalFail: a.criticalFail,
          responses: a.responses,
        }));
        const r = await post<{ results: { docNumber: string; status: string; message?: string }[] }>({ op: "audits", audits: payload });
        for (const x of r.results) {
          if (x.status === "created") created++;
          else if (x.status === "exists") skipped++;
          else {
            failed++;
            failures.push(`${x.docNumber}: ${x.message ?? "could not be saved"}`);
          }
        }
        done += batch.length;
        batch = [];
        batchBytes = 0;
        setProgress({ phase: "Inspections", done, total, created, skipped, failed });
        setErrors([...failures]);
        say(`Inspections: ${done} of ${total}`);
      };
      setProgress({ phase: "Inspections", done: 0, total, created, skipped, failed });
      for (const a of todo) {
        if (cancel.current) throw new Error("Stopped.");
        const size = JSON.stringify(a.responses).length;
        if (batch.length >= 6 || (batch.length > 0 && batchBytes + size > 1_800_000)) await flush();
        batch.push(a);
        batchBytes += size;
      }
      await flush();
      say("All done.");
      setFinished(true);
    } catch (err) {
      failures.push(err instanceof Error ? err.message : "The import stopped.");
      setErrors([...failures]);
      say("Stopped. Press Import again to carry on; what was already imported is skipped.");
    } finally {
      setRunning(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18, maxWidth: 900 }}>
      <section className="card" style={{ padding: 20 }}>
        <h2 style={{ fontSize: 15, fontWeight: 800, marginBottom: 8 }}>1. Choose the Mitti export files</h2>
        <p style={{ fontSize: 13, color: "var(--ink-2)", marginBottom: 10 }}>
          Select all the <strong>.csv</strong> files from the Mitti export (one per form). They are read here in your browser; nothing is sent yet.
        </p>
        <input type="file" accept=".csv" multiple disabled={running} onChange={(e) => onFiles(e.target.files)} />
        {reading && <p style={{ marginTop: 10, fontSize: 13 }}>Reading the files…</p>}
      </section>

      {plan && summary && (
        <section className="card" style={{ padding: 20 }}>
          <h2 style={{ fontSize: 15, fontWeight: 800, marginBottom: 8 }}>2. Check the summary</h2>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 12 }}>
            <span className="pill accent">{fileCount} files</span>
            <span className="pill accent">{plan.audits.length} inspections</span>
            <span className="pill accent">{plan.templates.length} forms</span>
            <span className="pill accent">{plan.customers.length} customers</span>
          </div>
          <p style={{ fontSize: 13, marginBottom: 6 }}>
            Scores are worked out from the answers that clearly mean good or bad (equipment condition, code compliance, thermal status, risk notes). Result:{" "}
            <strong>{summary.status.cleared} Cleared</strong>, <strong>{summary.status.marginal} Marginal</strong>, <strong>{summary.status.flagged} Flagged</strong>.{" "}
            {summary.unscored} inspections have no such answers and are counted as 100.
          </p>
          <p style={{ fontSize: 13, color: "var(--ink-2)", marginBottom: 12 }}>
            Imported inspections are numbered MIT-0001 onwards, are marked Approved, have no inspector (the original author stays in the answers) and keep every answer.
            Their customers start as Completed and settled, so they stay out of your to-do lists; no payment amounts are invented.
            Photos and signatures are not in this export.
          </p>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr>
                <th style={{ textAlign: "left", padding: "6px 4px", borderBottom: "1px solid var(--rule)" }}>Form</th>
                <th style={{ textAlign: "right", padding: "6px 4px", borderBottom: "1px solid var(--rule)" }}>Questions</th>
                <th style={{ textAlign: "right", padding: "6px 4px", borderBottom: "1px solid var(--rule)" }}>Inspections</th>
              </tr>
            </thead>
            <tbody>
              {plan.templates.map((t) => (
                <tr key={t.key}>
                  <td style={{ padding: "5px 4px", borderBottom: "1px solid var(--rule)" }}>{t.name}</td>
                  <td style={{ padding: "5px 4px", borderBottom: "1px solid var(--rule)", textAlign: "right" }}>{t.fields.length}</td>
                  <td style={{ padding: "5px 4px", borderBottom: "1px solid var(--rule)", textAlign: "right" }}>{summary.perTemplate.get(t.key) ?? 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p style={{ fontSize: 13, marginTop: 12 }}>
            Customers (one per site address), most inspected first:{" "}
            {plan.customers.slice(0, 6).map((c) => `${c.name} (${c.audits})`).join("; ")}
            {plan.customers.length > 6 ? `; and ${plan.customers.length - 6} more.` : "."}
          </p>
          {plan.problems.length > 0 && (
            <div role="alert" style={{ color: "var(--warn)", fontSize: 13, marginTop: 10 }}>
              {plan.problems.slice(0, 5).map((p) => (
                <div key={p}>{p}</div>
              ))}
            </div>
          )}
        </section>
      )}

      {plan && (
        <section className="card" style={{ padding: 20 }}>
          <h2 style={{ fontSize: 15, fontWeight: 800, marginBottom: 8 }}>3. Import</h2>
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, marginBottom: 10 }}>
            Try a small pilot first: only
            <input className="input" style={{ width: 80 }} inputMode="numeric" value={pilot} onChange={(e) => setPilot(e.target.value.replace(/\D/g, ""))} placeholder="all" disabled={running} />
            inspections (spread over the forms). Leave empty to import everything.
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, marginBottom: 12 }}>
            <input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} disabled={running} />
            I have checked the summary above.
          </label>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="btn primary" disabled={!reviewed || running} onClick={run}>
              {running ? "Importing…" : pilot ? `Import ${pilot} inspections` : `Import ${plan.audits.length} inspections`}
            </button>
            {running && (
              <button type="button" className="btn ghost" onClick={() => (cancel.current = true)}>
                Stop
              </button>
            )}
          </div>

          {progress && (
            <div style={{ marginTop: 16 }} aria-live="polite">
              <div style={{ fontSize: 13, fontWeight: 700 }}>
                {finished ? "Finished" : progress.phase}: {progress.done} of {progress.total} inspections
              </div>
              <div style={{ height: 8, borderRadius: 99, background: "var(--rule)", overflow: "hidden", margin: "6px 0" }}>
                <div style={{ height: "100%", width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 0}%`, background: "var(--accent)", transition: "width .3s" }} />
              </div>
              <div style={{ fontSize: 12.5, color: "var(--ink-2)" }}>
                {progress.created} added, {progress.skipped} already there, {progress.failed} problems
              </div>
            </div>
          )}
          {log.length > 0 && (
            <pre className="mono" style={{ marginTop: 12, fontSize: 11.5, maxHeight: 140, overflow: "auto", color: "var(--ink-2)", whiteSpace: "pre-wrap" }}>
              {log.join("\n")}
            </pre>
          )}
          {errors.length > 0 && (
            <div role="alert" style={{ marginTop: 12, color: "var(--danger)", fontSize: 13 }}>
              {errors.slice(0, 8).map((e) => (
                <div key={e}>{e}</div>
              ))}
              {errors.length > 8 && <div>…and {errors.length - 8} more.</div>}
            </div>
          )}
          {finished && (
            <p style={{ marginTop: 14, fontSize: 13.5 }}>
              <Link href="/audits" style={{ textDecoration: "underline", fontWeight: 700 }}>
                Open Audits
              </Link>{" "}
              to see them.
            </p>
          )}
        </section>
      )}
    </div>
  );
}
