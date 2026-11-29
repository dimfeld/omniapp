import { json } from "@sveltejs/kit";
import { downloadZip } from "client-zip";
import { archiveName, folderLabel } from "$lib/drop/format";
import { contentDisposition } from "$lib/server/drop-http";
import { drops } from "$lib/server/drops";
import type { RequestHandler } from "./$types";

/** Stream the complete files of a folder as a zip archive. */
export const GET: RequestHandler = ({ params }) => {
  const store = drops();
  const folder = store.getFolder(params.id);
  if (!folder) return json({ message: "Folder not found." }, { status: 404 });
  const files = folder.files.filter((file) => file.complete);
  if (!files.length) return json({ message: "No files are ready to download." }, { status: 404 });

  const entries = files.map((file) => ({
    name: file.name,
    lastModified: new Date(file.lastModified ?? file.createdAt),
    size: file.size,
  }));
  const zip = downloadZip(
    files.map((file, index) => ({ ...entries[index], input: Bun.file(store.filePath(file)) })),
    { metadata: entries }
  );
  zip.headers.set(
    "content-disposition",
    contentDisposition("attachment", archiveName(folderLabel(folder)))
  );
  zip.headers.set("cache-control", "no-store");
  return zip;
};
