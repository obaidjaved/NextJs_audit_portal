import { NextResponse } from "next/server";
import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { auth } from "@/lib/auth";

// Admin-only. The old Mitti inspection reports (PDFs) are far bigger than a serverless function accepts (4.5MB), so the
// "Attach the original PDFs" step on the Import page sends each one straight from the browser to Vercel Blob. This route
// only hands out the short-lived upload token, and only to a signed-in administrator, only for a PDF, only under mitti-reports/.

const MAX_PDF_BYTES = 30 * 1024 * 1024;
const NOT_READY =
  "PDF storage needs a Blob read-write token. Add BLOB_READ_WRITE_TOKEN (from the Blob store's .env.local tab) to this site's environment variables and redeploy.";

// Lets the page check up front, so it can show the real reason instead of failing 600 times.
export async function GET() {
  const session = await auth();
  if (!session?.user?.id || session.user.role !== "ADMIN") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ enabled: Boolean(process.env.BLOB_READ_WRITE_TOKEN), reason: NOT_READY });
}

export async function POST(request: Request) {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return NextResponse.json({ error: NOT_READY }, { status: 501 });

  const body = (await request.json()) as HandleUploadBody;

  // The token request comes from the signed-in browser; the completion callback comes from Vercel's servers (no session).
  if (body.type === "blob.generate-client-token") {
    const session = await auth();
    if (!session?.user?.id || session.user.role !== "ADMIN") return NextResponse.json({ error: "Only administrators can attach reports." }, { status: 403 });
  }

  try {
    const json = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (pathname) => {
        if (!/^mitti-reports\/MIT-\d{4,6}\.pdf$/.test(pathname)) throw new Error("Unexpected file name.");
        return {
          allowedContentTypes: ["application/pdf"],
          maximumSizeInBytes: MAX_PDF_BYTES,
          addRandomSuffix: true, // the link is unguessable, like every other file in the portal
        };
      },
      onUploadCompleted: async () => {},
    });
    return NextResponse.json(json);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Upload failed" }, { status: 400 });
  }
}
