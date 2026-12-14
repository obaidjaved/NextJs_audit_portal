import { requireAdminPage } from "@/lib/access";
import { MittiImporter } from "@/components/import/MittiImporter";
import { PdfAttacher } from "@/components/import/PdfAttacher";

export const metadata = { title: "Import from Mitti" };

// Admin-only, not linked from the menu: open /import to move the old Mitti inspections into the portal.
export default async function ImportPage() {
  await requireAdminPage();
  return (
    <div>
      <h1 className="disp" style={{ fontSize: 22, fontWeight: 800, marginBottom: 6 }}>Import from Mitti</h1>
      <p style={{ color: "var(--ink-2)", fontSize: 13.5, marginBottom: 20, maxWidth: 760 }}>
        Moves the old inspections, their forms (templates) and the sites they were done at (customers) into the portal. Nothing is written until you
        press Import, and running it again never creates duplicates.
      </p>
      <MittiImporter />
      <div style={{ marginTop: 18 }}>
        <PdfAttacher />
      </div>
    </div>
  );
}
