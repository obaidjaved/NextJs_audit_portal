import type { ReactNode } from "react";
import { auditStatus, type ResponseObject } from "@/lib/scoring";
import { findingResponses } from "@/lib/report-fields";
import { FindingsList } from "./FindingsList";

export const STATUS_PILL_CLASS: Record<string, string> = {
  "In Progress": "pending",
  "Pending Approval": "pending",
  "Ready to submit": "pending",
  "Needs Correction": "danger",
  Flagged: "danger",
  Cleared: "ok",
  Marginal: "warn",
};

const LABEL_STYLE = { fontSize: 11, fontWeight: 700, color: "var(--ink-2)", textTransform: "uppercase", letterSpacing: ".05em" } as const;

// Imported inspections keep their original Mitti report as a PDF; the notes hold one line with its link, shown here as a button.
const PDF_LINE = /^Original Mitti report \(PDF\): (https:\/\/[a-z0-9-]+\.public\.blob\.vercel-storage\.com\/mitti-reports\/[A-Za-z0-9._-]+\.pdf)$/i;

function NotesBlock({ notes }: { notes: string }) {
  const lines = notes.split("\n");
  const pdf = lines.map((l) => l.trim().match(PDF_LINE)?.[1]).find(Boolean);
  const text = lines.filter((l) => !PDF_LINE.test(l.trim())).join("\n").trim();
  return (
    <div style={{ marginBottom: 20 }}>
      <div style={{ ...LABEL_STYLE, marginBottom: 8 }}>Notes</div>
      {text && <p style={{ fontSize: 14, lineHeight: 1.6, whiteSpace: "pre-wrap" }}>{text}</p>}
      {pdf && (
        <p style={{ marginTop: text ? 10 : 0 }}>
          <a className="btn ghost sm" href={pdf} target="_blank" rel="noopener noreferrer">
            Open the original report (PDF)
          </a>
        </p>
      )}
    </div>
  );
}

export interface ReportAudit {
  docNumber: string;
  title: string;
  date: Date;
  score: number | null;
  draft: boolean;
  pendingApproval: boolean;
  readyToSubmit?: boolean;
  needsCorrection?: boolean;
  criticalFail: boolean;
  notes: string;
  responses: unknown;
  template?: { fields?: unknown };
  photos: unknown;
  signature: string | null;
  customer: { name: string; site: string | null };
  inspector: { name: string } | null;
}

export function AuditReport({ audit, headerSlot }: { audit: ReportAudit; headerSlot?: ReactNode }) {
  // The review stages that come before and around the score-based statuses.
  const status = audit.needsCorrection && audit.draft ? "Needs Correction" : audit.readyToSubmit ? "Ready to submit" : auditStatus(audit);
  const allResponses = Array.isArray(audit.responses) ? (audit.responses as ResponseObject[]) : [];
  // The signature is shown once, at the end, and the inspector, date and location are in the header, so none of them repeat in the findings.
  const responses = findingResponses(allResponses, audit.template);
  const signatureResponse = allResponses.find((r) => r.type === "signature" && r.value);
  const signature = audit.signature || (signatureResponse && signatureResponse.type === "signature" ? signatureResponse.value : null);
  const photos = Array.isArray(audit.photos) ? (audit.photos as { id: string; src: string }[]) : [];

  return (
    <div className="card" style={{ padding: 28, maxWidth: 760 }}>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16, marginBottom: 20, flexWrap: "wrap" }}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
            <span className={`pill ${STATUS_PILL_CLASS[status]}`}>{status}</span>
            <span className="mono" style={{ fontSize: 12.5, color: "var(--ink-2)" }}>{audit.docNumber}</span>
          </div>
          <h1 className="disp" style={{ fontSize: 22, fontWeight: 800 }}>{audit.title}</h1>
          <p style={{ fontSize: 13, color: "var(--ink-2)" }}>
            {audit.customer.name}
            {audit.customer.site ? ` · ${audit.customer.site}` : ""} ·{" "}
            {audit.date.toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" })}
          </p>
          {audit.inspector && <p style={{ fontSize: 12.5, color: "var(--ink-3)" }}>Inspector: {audit.inspector.name}</p>}
        </div>
        <div style={{ textAlign: "right" }}>
          {audit.score !== null && <div className="mono" style={{ fontSize: 30, fontWeight: 700 }}>{audit.score}</div>}
          {headerSlot}
        </div>
      </div>

      <div style={{ marginBottom: 20 }}>
        <div style={{ ...LABEL_STYLE, marginBottom: 4 }}>Findings</div>
        <FindingsList responses={responses} />
      </div>

      {audit.notes && <NotesBlock notes={audit.notes} />}

      {photos.length > 0 && (
        <div style={{ marginBottom: 20 }}>
          <div style={{ ...LABEL_STYLE, marginBottom: 8 }}>Photo Evidence</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
            {photos.map((p) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={p.id} src={p.src} alt="" style={{ width: 110, height: 110, objectFit: "cover", borderRadius: 12, border: "1px solid var(--rule)" }} />
            ))}
          </div>
        </div>
      )}

      {signature && (
        <div>
          <div style={{ ...LABEL_STYLE, marginBottom: 8 }}>Inspector Signature</div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={signature} alt="" style={{ maxWidth: 220, background: "#fff", borderRadius: 10, border: "1px solid var(--rule)" }} />
        </div>
      )}
    </div>
  );
}
