"use client";

import { useRef, useState } from "react";
import pdfMap from "@/lib/mitti/pdf-map.json";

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

type Entry = { path: string; docNumber: string };
type Result = { docNumber: string; status: "attached" | "exists" | "error"; message?: string };

const mb = (n: number) => (n / 1048576).toFixed(0);

const hex = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(new Error("could not read the file"));
    r.readAsDataURL(blob);
  });
}

// One PDF, sent through the portal to WordPress in pieces (a single request can only carry about 4.5MB). A file that fails part-way
// is started again from the beginning once, with a new id, so a half-received copy is never reused.
async function uploadPdf(docNumber: string, file: File, chunkBytes: number): Promise<string> {
  let last = "upload failed";
  for (let attempt = 0; attempt < 2; attempt++) {
    const upload = hex();
    const total = Math.max(1, Math.ceil(file.size / chunkBytes));
    try {
      for (let index = 0; index < total; index++) {
        const data = await toBase64(file.slice(index * chunkBytes, (index + 1) * chunkBytes));
        const res = await fetch("/api/admin/import/pdf", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ doc: docNumber, upload, index, total, data }) });
        const j = (await res.json().catch(() => ({}))) as { done?: boolean; url?: string; error?: string };
        if (!res.ok) throw new Error(j.error || `the server answered ${res.status}`);
        if (index === total - 1) {
          if (!j.done || !j.url) throw new Error("WordPress did not return the file address");
          return j.url;
        }
      }
    } catch (err) {
      last = err instanceof Error ? err.message : "upload failed";
      await sleep(1500);
    }
  }
  throw new Error(last);
}

// "Attach the original PDFs": the user picks the folder of exported Mitti PDFs (it contains pdf-map.json, which says which
// PDF belongs to which MIT- inspection). Each PDF goes straight from this browser to Blob storage, then the inspection's
// notes get a link to it. Safe to re-run: inspections that already have their PDF are skipped.
export function PdfAttacher() {
  const [map, setMap] = useState<Map<string, { file: File; docNumber: string }> | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [pilot, setPilot] = useState("");
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0, attached: 0, skipped: 0, failed: 0 });
  const [finished, setFinished] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [log, setLog] = useState<string[]>([]);
  const cancel = useRef(false);
  const say = (l: string) => setLog((x) => [...x.slice(-30), l]);

  async function onFiles(files: FileList | null) {
    setMap(null);
    setProblems([]);
    setFinished(false);
    setErrors([]);
    setLog([]);
    if (!files || files.length === 0) return;
    // Which PDF belongs to which inspection is built into this page (pdf-map.json is only a copy). Files are matched by
    // their batch folder and name, so choosing the whole mitti-pdfs folder or just one batch folder both work.
    const entries = (pdfMap as { entries: Entry[] }).entries;
    const byPath = new Map<string, File>();
    const byName = new Map<string, File[]>();
    for (const f of [...files]) {
      if (!f.name.toLowerCase().endsWith(".pdf")) continue;
      const parts = ((f as File & { webkitRelativePath?: string }).webkitRelativePath ?? "").split("/").filter(Boolean);
      if (parts.length >= 2) byPath.set(parts.slice(-2).join("/"), f);
      byName.set(f.name, [...(byName.get(f.name) ?? []), f]);
    }
    const out = new Map<string, { file: File; docNumber: string }>();
    for (const e of entries) {
      const name = e.path.split("/").pop() ?? "";
      const file = byPath.get(e.path) ?? (byName.get(name)?.length === 1 && !byPath.size ? byName.get(name)![0] : undefined);
      if (file) out.set(e.docNumber, { file, docNumber: e.docNumber });
    }
    if (out.size === 0) setProblems(["None of the chosen files matched an inspection. Choose the mitti-pdfs folder (or one of its batch-01 … batch-09 folders)."]);
    setMap(out);
  }

  async function run() {
    if (!map) return;
    cancel.current = false;
    setRunning(true);
    setFinished(false);
    setErrors([]);
    setLog([]);
    const failures: string[] = [];
    let attached = 0;
    let skipped = 0;
    let failed = 0;
    try {
      say("Checking that WordPress is ready to receive the PDFs…");
      const pre = await fetch("/api/admin/import/pdf");
      const pj = (await pre.json().catch(() => ({}))) as { enabled?: boolean; reason?: string; error?: string; chunkBytes?: number };
      if (!pre.ok) throw new Error(pj.error || "Could not check WordPress.");
      if (!pj.enabled) throw new Error(pj.reason || "WordPress is not ready.");
      const chunkBytes = pj.chunkBytes && pj.chunkBytes >= 262144 ? pj.chunkBytes : 2097152;

      say("Checking which inspections already have their PDF in WordPress…");
      const docs = [...map.keys()].sort();
      const have = new Set<string>();
      for (let i = 0; i < docs.length; i += 30) {
        if (cancel.current) throw new Error("Stopped.");
        const r = await post<{ have: string[]; old?: string[]; missing: string[] }>({ op: "pdfStatus", docNumbers: docs.slice(i, i + 30) });
        r.have.forEach((d) => have.add(d));
        if (r.missing.length) for (const d of r.missing) failures.push(`${d}: this inspection is not in the portal yet`);
      }
      let todo = docs.filter((d) => !have.has(d) && !failures.some((f) => f.startsWith(d + ":")));
      skipped = have.size;
      const limit = Number(pilot);
      if (pilot.trim() !== "" && Number.isFinite(limit) && limit > 0 && limit < todo.length) {
        // A pilot spreads across the list (oldest, middle, newest, and the largest files) rather than taking the first few.
        const step = todo.length / limit;
        todo = Array.from({ length: limit }, (_, i) => todo[Math.floor(i * step)]);
        say(`Pilot: attaching ${todo.length} reports.`);
      }
      setErrors([...failures]);
      setProgress({ done: 0, total: todo.length, attached, skipped, failed });

      let pending: { docNumber: string; url: string }[] = [];
      let done = 0;
      const flush = async () => {
        if (pending.length === 0) return;
        const items = pending;
        pending = [];
        const r = await post<{ results: Result[] }>({ op: "pdfs", items });
        for (const x of r.results) {
          if (x.status === "attached") attached++;
          else if (x.status === "exists") skipped++;
          else {
            failed++;
            failures.push(`${x.docNumber}: ${x.message ?? "could not be saved"}`);
          }
        }
        setErrors([...failures]);
        setProgress({ done, total: todo.length, attached, skipped, failed });
      };

      let next = 0;
      const worker = async () => {
        while (!cancel.current) {
          const docNumber = todo[next++];
          if (!docNumber) return;
          const file = map.get(docNumber)!.file;
          try {
            const head = new Uint8Array(await file.slice(0, 5).arrayBuffer());
            if (String.fromCharCode(...head) !== "%PDF-") throw new Error("not a PDF file");
            const url = await uploadPdf(docNumber, file, chunkBytes);
            pending.push({ docNumber, url });
          } catch (err) {
            failed++;
            failures.push(`${docNumber}: upload failed (${err instanceof Error ? err.message : "unknown"}; ${mb(file.size)} MB)`);
          }
          done++;
          if (pending.length >= 10) await flush();
          else setProgress({ done, total: todo.length, attached, skipped, failed });
          if (done % 20 === 0) say(`Reports: ${done} of ${todo.length}`);
        }
      };
      await Promise.all([worker(), worker()]);
      await flush();
      if (cancel.current) throw new Error("Stopped.");
      say("All done.");
      setFinished(true);
    } catch (err) {
      failures.push(err instanceof Error ? err.message : "Attaching stopped.");
      setErrors([...failures]);
      say("Stopped. Press the button again to carry on; reports already attached are skipped.");
    } finally {
      setRunning(false);
    }
  }

  return (
    <section className="card" style={{ padding: 20, maxWidth: 900 }}>
      <h2 style={{ fontSize: 15, fontWeight: 800, marginBottom: 8 }}>Attach the original PDF reports</h2>
      <p style={{ fontSize: 13, color: "var(--ink-2)", marginBottom: 10 }}>
        Choose the <strong>mitti-pdfs</strong> folder, or one of its <strong>batch</strong> folders to do them a batch at a time. Each report is saved in the
        WordPress <strong>Media Library</strong> and the inspection gets an <em>Open the original report (PDF)</em> button. A report that was put on Vercel earlier is
        replaced by the WordPress copy. Nothing else on an inspection changes except that one line in the Notes.
      </p>
      <input
        type="file"
        multiple
        disabled={running}
        onChange={(e) => onFiles(e.target.files)}
        {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
      />
      {map && (
        <>
          <p style={{ fontSize: 13, marginTop: 12 }}>
            Found <strong>{map.size}</strong> of {(pdfMap as { entries: Entry[] }).entries.length} reports ({mb([...map.values()].reduce((s, v) => s + v.file.size, 0))} MB in total).
          </p>
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, margin: "10px 0" }}>
            Try a small pilot first: only
            <input className="input" style={{ width: 80 }} inputMode="numeric" value={pilot} onChange={(e) => setPilot(e.target.value.replace(/\D/g, ""))} placeholder="all" disabled={running} />
            reports. Leave empty to attach everything.
          </label>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="btn primary" disabled={running} onClick={run}>
              {running ? "Attaching…" : pilot ? `Attach ${pilot} reports` : `Attach ${map.size} reports`}
            </button>
            {running && (
              <button type="button" className="btn ghost" onClick={() => (cancel.current = true)}>
                Stop
              </button>
            )}
          </div>
        </>
      )}
      {problems.length > 0 && (
        <div role="alert" style={{ color: "var(--warn)", fontSize: 13, marginTop: 10 }}>
          {problems.map((p) => (
            <div key={p}>{p}</div>
          ))}
        </div>
      )}
      {progress.total > 0 && (
        <div style={{ marginTop: 16 }} aria-live="polite">
          <div style={{ fontSize: 13, fontWeight: 700 }}>
            {finished ? "Finished" : "Working"}: {progress.done} of {progress.total} reports
          </div>
          <div style={{ height: 8, borderRadius: 99, background: "var(--rule)", overflow: "hidden", margin: "6px 0" }}>
            <div style={{ height: "100%", width: `${Math.round((progress.done / progress.total) * 100)}%`, background: "var(--accent)", transition: "width .3s" }} />
          </div>
          <div style={{ fontSize: 12.5, color: "var(--ink-2)" }}>
            {progress.attached} attached, {progress.skipped} already in WordPress, {progress.failed} problems
          </div>
        </div>
      )}
      {log.length > 0 && (
        <pre className="mono" style={{ marginTop: 12, fontSize: 11.5, maxHeight: 120, overflow: "auto", color: "var(--ink-2)", whiteSpace: "pre-wrap" }}>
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
    </section>
  );
}
