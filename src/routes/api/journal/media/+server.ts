import { micropubConfig, MicropubError, uploadMedia } from "$lib/server/micropub";
import { json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = async ({ request }) => {
  const config = micropubConfig();
  if (!config) {
    return json({ message: "Set MICROPUB_TOKEN on the server to upload images." }, { status: 503 });
  }

  let file: FormDataEntryValue | null;
  try {
    file = (await request.formData()).get("file");
  } catch {
    return json({ message: "Invalid upload." }, { status: 400 });
  }
  if (!(file instanceof File)) {
    return json({ message: 'Send the image in a "file" field.' }, { status: 400 });
  }

  try {
    return json({ url: await uploadMedia(config, file) });
  } catch (cause) {
    if (cause instanceof MicropubError) {
      const status = cause.status >= 400 && cause.status < 600 ? cause.status : 502;
      return json({ message: cause.message }, { status });
    }
    return json({ message: "Could not reach the media endpoint." }, { status: 502 });
  }
};
