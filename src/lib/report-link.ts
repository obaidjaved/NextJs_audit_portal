// The original Mitti report of an imported inspection is a PDF kept in the WordPress Media Library (earlier uploads sit in Vercel
// Blob); the audit's notes carry one line with its link. Only links to those two places are ever accepted or shown as a button,
// so someone typing a look-alike line into the notes can't send readers to another site.
// Server-side only: it reads the WordPress address from the environment.

export const PDF_MARK = "Original Mitti report (PDF): ";

function wpBase(): URL | null {
  try {
    return process.env.WP_API_URL ? new URL(process.env.WP_API_URL) : null;
  } catch {
    return null;
  }
}

/** Which store a report link points at, or null if it isn't one of ours. */
export function reportLinkKind(raw: string): "wordpress" | "blob" | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.username || u.password || u.search || u.hash) return null;
  const host = u.host.toLowerCase();
  if (u.protocol === "https:" && /^[a-z0-9-]+\.public\.blob\.vercel-storage\.com$/.test(host) && /^\/mitti-reports\/[A-Za-z0-9._-]+\.pdf$/i.test(u.pathname)) return "blob";
  const wp = wpBase();
  // Same address and protocol as the WordPress back end (https in production).
  if (wp && host === wp.host.toLowerCase() && u.protocol === wp.protocol && /^\/(?:[A-Za-z0-9._-]+\/)*mitti-report-MIT-\d{4,6}-[a-f0-9]{12}\.pdf$/i.test(u.pathname)) return "wordpress";
  return null;
}

/** The report link on a PDF_MARK line of the notes, if there is a valid one. */
export function findReportLink(notes: string): { url: string; kind: "wordpress" | "blob" } | null {
  for (const line of notes.split("\n")) {
    const t = line.trim();
    if (!t.startsWith(PDF_MARK)) continue;
    const url = t.slice(PDF_MARK.length).trim();
    const kind = reportLinkKind(url);
    if (kind) return { url, kind };
  }
  return null;
}

/** The notes with the report line(s) removed. */
export function notesWithoutReportLink(notes: string): string {
  return notes
    .split("\n")
    .filter((l) => !l.trim().startsWith(PDF_MARK))
    .join("\n")
    .trim();
}
