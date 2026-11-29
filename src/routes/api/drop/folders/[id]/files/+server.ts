import { json } from "@sveltejs/kit";
import { drops, type NewDropFile } from "$lib/server/drops";
import { dropErrorResponse } from "$lib/server/drop-http";
import type { RequestHandler } from "./$types";

function validFile(file: unknown): file is NewDropFile {
  if (!file || typeof file !== "object") return false;
  const value = file as Record<string, unknown>;
  return (
    typeof value.name === "string" &&
    typeof value.size === "number" &&
    Number.isSafeInteger(value.size) &&
    value.size >= 0 &&
    (value.mimeType === undefined || typeof value.mimeType === "string") &&
    (value.lastModified === undefined ||
      value.lastModified === null ||
      typeof value.lastModified === "number")
  );
}

/** Register files in a folder. The bytes are sent next with PUT /api/drop/files/[id]. */
export const POST: RequestHandler = async ({ params, request }) => {
  const body = (await request.json()) as { files?: unknown };
  if (!Array.isArray(body.files) || body.files.length === 0 || !body.files.every(validFile)) {
    return json({ message: "No valid files were provided." }, { status: 400 });
  }
  try {
    return json(await drops().addFiles(params.id, body.files), { status: 201 });
  } catch (error) {
    return dropErrorResponse(error);
  }
};
