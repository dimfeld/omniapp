import { json } from "@sveltejs/kit";
import { drops } from "$lib/server/drops";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = ({ params }) => {
  const folder = drops().getFolder(params.id);
  if (!folder) return json({ message: "Folder not found." }, { status: 404 });
  return json(folder);
};

/** Rename a folder (`name`, null to clear) or restart its expiry time (`keep: true`). */
export const PATCH: RequestHandler = async ({ params, request }) => {
  const body = (await request.json()) as { name?: unknown; keep?: unknown };
  if (body.name !== undefined && body.name !== null && typeof body.name !== "string") {
    return json({ message: "Invalid name." }, { status: 400 });
  }
  const folder = drops().updateFolder(params.id, {
    name: body.name as string | null | undefined,
    keep: body.keep === true,
  });
  if (!folder) return json({ message: "Folder not found." }, { status: 404 });
  return json(folder);
};

export const DELETE: RequestHandler = async ({ params }) => {
  if (!(await drops().deleteFolder(params.id))) {
    return json({ message: "Folder not found." }, { status: 404 });
  }
  return new Response(null, { status: 204 });
};
