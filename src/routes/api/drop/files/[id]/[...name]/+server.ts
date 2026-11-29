import { json } from "@sveltejs/kit";
import { inlineType } from "$lib/drop/format";
import { contentDisposition } from "$lib/server/drop-http";
import { drops } from "$lib/server/drops";
import type { RequestHandler } from "./$types";

/**
 * Download a file. The URL ends with the file name, so `curl -O` and `wget` save it with the
 * right name. Add `?inline` to open the file in the browser. Single byte ranges are supported.
 */
export const GET: RequestHandler = ({ params, request, url }) => {
  const store = drops();
  const file = store.getFile(params.id);
  if (!file) return json({ message: "File not found." }, { status: 404 });
  if (!file.complete) return json({ message: "The file is still uploading." }, { status: 409 });

  const baseName = file.name.split("/").pop() ?? file.name;
  // Only allow-listed types open inline, so uploaded HTML or SVG cannot run on this origin.
  const previewAs = url.searchParams.has("inline") ? inlineType(file.mimeType, baseName) : null;
  const headers = new Headers({
    "content-type": previewAs
      ? previewAs === "text/plain"
        ? "text/plain; charset=utf-8"
        : previewAs
      : "application/octet-stream",
    "content-disposition": contentDisposition(previewAs ? "inline" : "attachment", baseName),
    "accept-ranges": "bytes",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });

  const blob = Bun.file(store.filePath(file));
  const range = request.headers.get("range")?.match(/^bytes=(\d*)-(\d*)$/);
  if (range && file.size > 0 && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : file.size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : file.size - 1;
    start = Math.max(0, start);
    end = Math.min(end, file.size - 1);
    if (start > end) {
      headers.set("content-range", `bytes */${file.size}`);
      return new Response(null, { status: 416, headers });
    }
    headers.set("content-range", `bytes ${start}-${end}/${file.size}`);
    headers.set("content-length", String(end - start + 1));
    return new Response(blob.slice(start, end + 1), { status: 206, headers });
  }

  headers.set("content-length", String(file.size));
  return new Response(blob, { headers });
};
