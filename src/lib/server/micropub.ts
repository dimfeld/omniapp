export type FetchFunction = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<Response>;

export type MicropubConfig = {
  token: string;
  endpoint: string;
  mediaEndpoint: string;
  siteUrl: string;
  timeZone: string;
};

export type JournalPost = {
  url: string;
  content: string;
  category: string[];
  draft: boolean;
  updated: string | null;
};

export type JournalState = {
  date: string;
  url: string;
  post: JournalPost | null;
  deleted: boolean;
};

export type JournalSave = {
  /** The day that the editor loaded, as YYYY-MM-DD. */
  date: string;
  content: string;
  category: string[];
  draft: boolean;
  /** The `updated` value that the editor loaded. A different value on the server is a conflict. */
  expectedUpdated: string | null;
  /** True when the editor loaded no post for the day. */
  expectedNew: boolean;
};

export class MicropubError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

export function micropubConfig(): MicropubConfig | null {
  const token = process.env.MICROPUB_TOKEN;
  if (!token) return null;
  const endpoint = process.env.MICROPUB_ENDPOINT ?? "https://micropub.imfeld.dev/micropub";
  return {
    token,
    endpoint,
    mediaEndpoint: process.env.MICROPUB_MEDIA_ENDPOINT ?? new URL("/media", endpoint).toString(),
    siteUrl: (process.env.MICROPUB_SITE_URL ?? "https://imfeld.dev").replace(/\/+$/, ""),
    timeZone: process.env.MICROPUB_TIME_ZONE ?? "Pacific/Honolulu",
  };
}

/** Today's date as YYYY-MM-DD in the given time zone. */
export function todayIn(timeZone: string, now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function journalUrl(siteUrl: string, date: string) {
  return `${siteUrl}/journals/${date.slice(0, 4)}/${date.slice(5, 7)}/${date}`;
}

async function errorFrom(response: Response, fallback: string) {
  let description = "";
  try {
    const body = (await response.json()) as { error?: string; error_description?: string };
    description = body.error_description || body.error || "";
  } catch {
    /* Not JSON. */
  }
  return new MicropubError(
    description ? `${fallback}: ${description}` : `${fallback} (HTTP ${response.status})`,
    response.status
  );
}

function first(value: unknown): unknown {
  return Array.isArray(value) ? value[0] : value;
}

function contentText(value: unknown): string {
  const item = first(value);
  if (typeof item === "string") return item;
  if (item && typeof item === "object") {
    const { markdown, value: text, html } = item as Record<string, unknown>;
    for (const candidate of [markdown, text, html]) {
      if (typeof candidate === "string") return candidate;
    }
  }
  return "";
}

export async function getJournal(
  config: MicropubConfig,
  fetchImpl: FetchFunction = fetch,
  now = new Date()
): Promise<JournalState> {
  const date = todayIn(config.timeZone, now);
  const url = journalUrl(config.siteUrl, date);
  const query = new URL(config.endpoint);
  query.searchParams.set("q", "source");
  query.searchParams.set("url", url);
  const response = await fetchImpl(query, {
    headers: { authorization: `Bearer ${config.token}`, accept: "application/json" },
  });
  if (response.status === 404) return { date, url, post: null, deleted: false };
  if (response.status === 410) return { date, url, post: null, deleted: true };
  if (!response.ok) throw await errorFrom(response, "Could not read today's journal");

  const body = (await response.json()) as { properties?: Record<string, unknown> };
  const properties = body.properties ?? (body as Record<string, unknown>);
  const category = properties.category;
  const updated = first(properties.updated) ?? first(properties.published);
  return {
    date,
    url,
    deleted: false,
    post: {
      url: (first(properties.url) as string | undefined) ?? url,
      content: contentText(properties.content),
      category: Array.isArray(category)
        ? category.filter((item): item is string => typeof item === "string")
        : [],
      draft: first(properties["post-status"]) === "draft",
      updated: typeof updated === "string" ? updated : null,
    },
  };
}

export async function saveJournal(
  config: MicropubConfig,
  save: JournalSave,
  fetchImpl: FetchFunction = fetch,
  now = new Date()
): Promise<JournalState> {
  const current = await getJournal(config, fetchImpl, now);
  if (current.deleted) {
    throw new MicropubError(
      "Today's journal was deleted. Restore it on the site before you edit it.",
      410
    );
  }
  if (current.date !== save.date) {
    throw new MicropubError(
      `The day changed to ${current.date}. Copy your text, then reload to edit the new day.`,
      409
    );
  }
  if (
    current.post
      ? save.expectedNew || current.post.updated !== save.expectedUpdated
      : !save.expectedNew
  ) {
    throw new MicropubError(
      "Today's journal changed after you loaded it. Reload it, then make your changes again.",
      409
    );
  }

  const headers = {
    authorization: `Bearer ${config.token}`,
    "content-type": "application/json",
    accept: "application/json",
  };
  const status = save.draft ? "draft" : "published";

  if (current.post) {
    const response = await fetchImpl(config.endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        action: "update",
        url: current.post.url,
        replace: {
          content: [save.content],
          "post-status": [status],
          ...(save.category.length ? { category: save.category } : {}),
        },
        ...(!save.category.length && current.post.category.length ? { delete: ["category"] } : {}),
      }),
    });
    if (!response.ok) throw await errorFrom(response, "Could not save today's journal");
  } else {
    const response = await fetchImpl(config.endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        type: ["h-entry"],
        properties: {
          "mp-channel": ["journals"],
          content: [save.content],
          "post-status": [status],
          ...(save.category.length ? { category: save.category } : {}),
        },
      }),
    });
    if (!response.ok) throw await errorFrom(response, "Could not create today's journal");
  }

  return getJournal(config, fetchImpl, now);
}

/** The image types that the media endpoint accepts. SVG is not allowed. */
export const MEDIA_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
]);

/** The largest file that the media endpoint accepts. */
export const MEDIA_MAX_SIZE = 25 * 1024 * 1024;

/** Upload an image to the media endpoint and return its public URL. */
export async function uploadMedia(
  config: MicropubConfig,
  file: File,
  fetchImpl: FetchFunction = fetch
): Promise<string> {
  if (!MEDIA_TYPES.has(file.type)) {
    throw new MicropubError(`Unsupported image type: ${file.type || "unknown"}`, 400);
  }
  if (file.size > MEDIA_MAX_SIZE) {
    throw new MicropubError("The image is larger than 25 MB.", 413);
  }

  const form = new FormData();
  form.append("file", file, file.name || "image");
  const response = await fetchImpl(config.mediaEndpoint, {
    method: "POST",
    headers: { authorization: `Bearer ${config.token}`, accept: "application/json" },
    body: form,
  });
  if (!response.ok) throw await errorFrom(response, "Could not upload the image");

  const location = response.headers.get("location");
  if (!location) {
    throw new MicropubError("The media endpoint did not return the image URL.", 502);
  }
  return new URL(location, config.mediaEndpoint).toString();
}
