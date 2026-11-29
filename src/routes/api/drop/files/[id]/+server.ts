import { json } from "@sveltejs/kit";
import { drops } from "$lib/server/drops";
import { dropErrorResponse } from "$lib/server/drop-http";
import type { RequestHandler } from "./$types";

/** Upload one chunk. `?offset=` must equal the bytes the server already has. */
export const PUT: RequestHandler = async ({ params, request, url }) => {
  const offset = Number(url.searchParams.get("offset") ?? "0");
  if (!Number.isSafeInteger(offset) || offset < 0) {
    return json({ message: "Invalid offset." }, { status: 400 });
  }
  try {
    return json(await drops().writeChunk(params.id, offset, request.body));
  } catch (error) {
    return dropErrorResponse(error);
  }
};

export const GET: RequestHandler = ({ params }) => {
  const file = drops().getFile(params.id);
  if (!file) return json({ message: "File not found." }, { status: 404 });
  return json(file);
};

export const DELETE: RequestHandler = async ({ params }) => {
  if (!(await drops().deleteFile(params.id))) {
    return json({ message: "File not found." }, { status: 404 });
  }
  return new Response(null, { status: 204 });
};
