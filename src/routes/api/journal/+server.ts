import { getJournal, micropubConfig, MicropubError, saveJournal } from "$lib/server/micropub";
import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";

const notConfigured = () =>
  json({ message: "Set MICROPUB_TOKEN on the server to edit the journal." }, { status: 503 });

function failure(cause: unknown) {
  if (cause instanceof MicropubError) {
    const status = cause.status >= 400 && cause.status < 600 ? cause.status : 502;
    return json({ message: cause.message }, { status });
  }
  return json({ message: "Could not reach the Micropub server." }, { status: 502 });
}

export const GET: RequestHandler = async () => {
  const config = micropubConfig();
  if (!config) return notConfigured();
  try {
    return json(await getJournal(config));
  } catch (cause) {
    return failure(cause);
  }
};

export const PUT: RequestHandler = async ({ request }) => {
  const config = micropubConfig();
  if (!config) return notConfigured();

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return json({ message: "Invalid request." }, { status: 400 });
  }
  const { date, content, category, draft, expectedUpdated, expectedNew } = body;
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date))
    return json({ message: "Invalid date." }, { status: 400 });
  if (typeof content !== "string" || !content.trim())
    return json({ message: "Enter some text for the journal." }, { status: 400 });
  if (!Array.isArray(category) || !category.every((tag) => typeof tag === "string"))
    return json({ message: "Invalid tags." }, { status: 400 });
  if (typeof draft !== "boolean" || typeof expectedNew !== "boolean")
    return json({ message: "Invalid request." }, { status: 400 });
  if (expectedUpdated !== null && typeof expectedUpdated !== "string")
    return json({ message: "Invalid request." }, { status: 400 });

  try {
    const tags = [...new Set(category.map((tag) => tag.trim()).filter(Boolean))];
    return json(
      await saveJournal(config, {
        date,
        content,
        category: tags,
        draft,
        expectedUpdated,
        expectedNew,
      })
    );
  } catch (cause) {
    return failure(cause);
  }
};
