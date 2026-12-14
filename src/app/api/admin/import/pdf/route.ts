import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { wp } from "@/lib/wp/client";
import { RepoError } from "@/lib/repo-types";

// Admin-only. The original Mitti reports (PDFs) go into the WordPress Media Library. A request to this site can carry about 4.5MB,
// far less than some of the PDFs, so the Import page sends each file in pieces of 2MB; each piece is passed on to the plugin, which
// puts the file back together. Only the signed-in administrator's own session is used; no key or token reaches the browser.

export const maxDuration = 60;

const piece = z.object({
  doc: z.string().regex(/^MIT-\d{4,6}$/),
  upload: z.string().regex(/^[a-f0-9]{16,32}$/),
  index: z.number().int().min(0).max(39),
  total: z.number().int().min(1).max(40),
  data: z.string().min(1).max(3_200_000),
});

async function admin() {
  const session = await auth();
  if (!session?.user?.id) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) } as const;
  if (session.user.role !== "ADMIN") return { error: NextResponse.json({ error: "Only administrators can attach reports." }, { status: 403 }) } as const;
  return { id: session.user.id } as const;
}

// The page asks first, so it can say what is missing (the plugin update, say) instead of failing hundreds of times.
export async function GET() {
  const a = await admin();
  if ("error" in a) return a.error;
  if (!process.env.WP_API_URL || !process.env.WP_API_KEY) {
    return NextResponse.json({ enabled: false, reason: "This portal is not connected to the WordPress back end, so there is no Media Library to store the PDFs in." });
  }
  try {
    const r = await wp<{ ok: boolean; version: string; chunkBytes: number }>("/report-pdf/ready", { userId: a.id, timeoutMs: 20000 });
    if (!r.ok) return NextResponse.json({ enabled: false, reason: "WordPress can't write to its uploads folder. Ask your host to check the permissions of wp-content/uploads." });
    return NextResponse.json({ enabled: true, chunkBytes: r.chunkBytes, version: r.version });
  } catch (err) {
    if (err instanceof RepoError && err.status === 404) {
      return NextResponse.json({ enabled: false, reason: "The TAP Ops plugin on WordPress is out of date. Install tap-ops-plugin.zip (version 1.13.0 or newer) first." });
    }
    return NextResponse.json({ enabled: false, reason: err instanceof Error ? err.message : "Could not reach WordPress." });
  }
}

export async function POST(request: Request) {
  const a = await admin();
  if ("error" in a) return a.error;
  let body;
  try {
    body = piece.safeParse(await request.json());
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  if (!body.success) return NextResponse.json({ error: "Invalid upload piece." }, { status: 400 });
  try {
    const r = await wp<{ done: boolean; next?: number; url?: string; id?: number }>("/report-pdf", { method: "POST", body: body.data, userId: a.id, timeoutMs: 45000 });
    return NextResponse.json(r);
  } catch (err) {
    const status = err instanceof RepoError ? err.status : 500;
    return NextResponse.json({ error: err instanceof Error ? err.message : "Upload failed" }, { status: status >= 400 && status < 600 ? status : 500 });
  }
}
