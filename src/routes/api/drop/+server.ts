import { json } from "@sveltejs/kit";
import { dropChunkSize, drops } from "$lib/server/drops";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async () =>
  json({ ...(await drops().listing()), chunkSize: dropChunkSize });

/** Create a new, empty folder. The client adds files to it next. */
export const POST: RequestHandler = async ({ request }) => {
  const body = (await request.json().catch(() => ({}))) as { name?: unknown };
  const name = typeof body.name === "string" ? body.name : null;
  return json(await drops().createFolder(name), { status: 201 });
};
