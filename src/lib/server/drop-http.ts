import { json } from "@sveltejs/kit";
import { DropError } from "$lib/server/drops";

/** Turn a DropError into a JSON response. Other errors are thrown again. */
export function dropErrorResponse(error: unknown) {
  if (error instanceof DropError) {
    return json(
      {
        message: error.message,
        ...(error.received === undefined ? {} : { received: error.received }),
      },
      { status: error.status }
    );
  }
  throw error;
}

/** Content-Disposition value with an ASCII fallback and an RFC 5987 UTF-8 name. */
export function contentDisposition(type: "attachment" | "inline", name: string) {
  const fallback = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${type}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
