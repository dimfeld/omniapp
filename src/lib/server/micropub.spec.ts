import { describe, expect, it } from "vitest";
import {
  getJournal,
  journalUrl,
  MicropubError,
  saveJournal,
  todayIn,
  type FetchFunction,
  type MicropubConfig,
  uploadMedia,
} from "./micropub";

const config: MicropubConfig = {
  token: "mp_test",
  endpoint: "https://micropub.example/micropub",
  mediaEndpoint: "https://micropub.example/media",
  siteUrl: "https://site.example",
  timeZone: "Pacific/Honolulu",
};
// 2026-11-29 05:00 UTC is still 2026-11-28 in Honolulu.
const now = new Date("2026-11-29T05:00:00Z");
const url = "https://site.example/journals/2026/11/2026-11-28";

type Call = { url: string; method: string; body: unknown; auth: string | null };

function server(responses: Array<() => Response>) {
  const calls: Call[] = [];
  const fetchImpl: FetchFunction = async (input, init) => {
    const headers = new Headers(init?.headers);
    calls.push({
      url: input.toString(),
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(init.body as string) : undefined,
      auth: headers.get("authorization"),
    });
    const next = responses.shift();
    if (!next) throw new Error("Unexpected request");
    return next();
  };
  return { calls, fetchImpl };
}

const source = (properties: Record<string, unknown>) => () => Response.json({ properties });
const notFound = () =>
  Response.json({ error: "not_found", error_description: "No post" }, { status: 404 });

describe("micropub journal", () => {
  it("uses the site time zone for today", () => {
    expect(todayIn("Pacific/Honolulu", now)).toBe("2026-11-28");
    expect(journalUrl("https://site.example", "2026-11-28")).toBe(url);
  });

  it("reads today's journal source", async () => {
    const { calls, fetchImpl } = server([
      source({
        content: ["Hello"],
        category: ["a", "b"],
        "post-status": ["draft"],
        updated: ["2026-11-28T10:00:00-10:00"],
        url: [url],
      }),
    ]);
    const state = await getJournal(config, fetchImpl, now);
    expect(calls[0].auth).toBe("Bearer mp_test");
    const query = new URL(calls[0].url);
    expect(query.searchParams.get("q")).toBe("source");
    expect(query.searchParams.get("url")).toBe(url);
    expect(state).toEqual({
      date: "2026-11-28",
      url,
      deleted: false,
      post: {
        url,
        content: "Hello",
        category: ["a", "b"],
        draft: true,
        updated: "2026-11-28T10:00:00-10:00",
      },
    });
  });

  it("reports a missing or deleted day", async () => {
    const missing = server([notFound]);
    expect((await getJournal(config, missing.fetchImpl, now)).post).toBeNull();
    const gone = server([() => new Response(null, { status: 410 })]);
    expect((await getJournal(config, gone.fetchImpl, now)).deleted).toBe(true);
  });

  it("creates the day's journal in the journals channel", async () => {
    const { calls, fetchImpl } = server([
      notFound,
      () => new Response(null, { status: 201, headers: { location: url } }),
      source({ content: ["New"], updated: ["t1"] }),
    ]);
    const state = await saveJournal(
      config,
      {
        date: "2026-11-28",
        content: "New",
        category: [],
        draft: false,
        expectedUpdated: null,
        expectedNew: true,
      },
      fetchImpl,
      now
    );
    expect(calls[1]).toMatchObject({
      method: "POST",
      body: {
        type: ["h-entry"],
        properties: {
          "mp-channel": ["journals"],
          content: ["New"],
          "post-status": ["published"],
        },
      },
    });
    expect(state.post?.content).toBe("New");
  });

  it("replaces the content of an existing day and removes cleared tags", async () => {
    const { calls, fetchImpl } = server([
      source({ content: ["Old"], category: ["x"], updated: ["t1"], url: [url] }),
      () => new Response(null, { status: 204 }),
      source({ content: ["Edited"], updated: ["t2"], url: [url] }),
    ]);
    await saveJournal(
      config,
      {
        date: "2026-11-28",
        content: "Edited",
        category: [],
        draft: true,
        expectedUpdated: "t1",
        expectedNew: false,
      },
      fetchImpl,
      now
    );
    expect(calls[1].body).toEqual({
      action: "update",
      url,
      replace: { content: ["Edited"], "post-status": ["draft"] },
      delete: ["category"],
    });
  });

  it("refuses to overwrite changes made after the editor loaded", async () => {
    const { calls, fetchImpl } = server([source({ content: ["Appended"], updated: ["t2"] })]);
    const result = saveJournal(
      config,
      {
        date: "2026-11-28",
        content: "Mine",
        category: [],
        draft: false,
        expectedUpdated: "t1",
        expectedNew: false,
      },
      fetchImpl,
      now
    );
    await expect(result).rejects.toBeInstanceOf(MicropubError);
    await expect(result).rejects.toMatchObject({ status: 409 });
    expect(calls).toHaveLength(1);
  });

  it("refuses to save after the day changes", async () => {
    const { fetchImpl } = server([notFound]);
    await expect(
      saveJournal(
        config,
        {
          date: "2026-11-27",
          content: "Late",
          category: [],
          draft: false,
          expectedUpdated: null,
          expectedNew: true,
        },
        fetchImpl,
        now
      )
    ).rejects.toMatchObject({ status: 409 });
  });

  it("passes the server's error description through", async () => {
    const { fetchImpl } = server([
      () =>
        Response.json(
          { error: "insufficient_scope", error_description: "Needs update" },
          { status: 403 }
        ),
    ]);
    await expect(getJournal(config, fetchImpl, now)).rejects.toThrow("Needs update");
  });
});

describe("micropub media", () => {
  const photo = () => new File([new Uint8Array([1, 2, 3])], "photo.jpg", { type: "image/jpeg" });

  it("uploads the file and returns the Location URL", async () => {
    let sent: { url: string; auth: string | null; file: FormDataEntryValue | null } | undefined;
    const fetchImpl: FetchFunction = async (input, init) => {
      sent = {
        url: input.toString(),
        auth: new Headers(init?.headers).get("authorization"),
        file: (init!.body as FormData).get("file"),
      };
      return new Response(null, {
        status: 201,
        headers: { location: "https://images.example/media/2026/11/abc-photo.jpg" },
      });
    };

    await expect(uploadMedia(config, photo(), fetchImpl)).resolves.toBe(
      "https://images.example/media/2026/11/abc-photo.jpg"
    );
    expect(sent?.url).toBe("https://micropub.example/media");
    expect(sent?.auth).toBe("Bearer mp_test");
    expect(sent?.file).toBeInstanceOf(File);
    expect((sent!.file as File).name).toBe("photo.jpg");
  });

  it("resolves a relative Location against the media endpoint", async () => {
    const fetchImpl: FetchFunction = async () =>
      new Response(null, { status: 201, headers: { location: "/files/a.jpg" } });
    await expect(uploadMedia(config, photo(), fetchImpl)).resolves.toBe(
      "https://micropub.example/files/a.jpg"
    );
  });

  it("refuses unsupported types before it sends a request", async () => {
    const fetchImpl: FetchFunction = async () => {
      throw new Error("Unexpected request");
    };
    const svg = new File(["<svg/>"], "a.svg", { type: "image/svg+xml" });
    await expect(uploadMedia(config, svg, fetchImpl)).rejects.toThrow("Unsupported image type");
  });

  it("reports the server's error", async () => {
    const fetchImpl: FetchFunction = async () =>
      Response.json(
        { error: "insufficient_scope", error_description: "Requires the media scope" },
        { status: 403 }
      );
    const result = uploadMedia(config, photo(), fetchImpl);
    await expect(result).rejects.toBeInstanceOf(MicropubError);
    await expect(result).rejects.toThrow("Could not upload the image: Requires the media scope");
  });
});
