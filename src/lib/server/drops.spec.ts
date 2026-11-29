import { Database } from "bun:sqlite";
import { mkdtemp, readFile, readdir, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrateDatabase } from "./database";
import {
  chunkSizeFor,
  createDropStore,
  DropError,
  sanitizeFileName,
  uniqueFileName,
  type DropStore,
} from "./drops";
import { archiveName, folderLabel, formatBytes, formatDuration } from "$lib/drop/format";

function stream(...parts: string[]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(new TextEncoder().encode(part));
      controller.close();
    },
  });
}

const day = 24 * 60 * 60 * 1000;

describe("file drop helpers", () => {
  it("keeps directory parts but removes unsafe path parts", () => {
    expect(sanitizeFileName("photos/2024/a.jpg")).toBe("photos/2024/a.jpg");
    expect(sanitizeFileName("../../etc/passwd")).toBe("etc/passwd");
    expect(sanitizeFileName("/abs\\win\\path.txt")).toBe("abs/win/path.txt");
    expect(sanitizeFileName("..")).toBe("file");
  });

  it("adds a number before the extension for duplicate names", () => {
    const taken = new Set(["a.txt", "a (2).txt", "dir/b"]);
    expect(uniqueFileName("a.txt", taken)).toBe("a (3).txt");
    expect(uniqueFileName("dir/b", taken)).toBe("dir/b (2)");
    expect(uniqueFileName("new.txt", taken)).toBe("new.txt");
  });

  it("chooses a chunk size that fits the body size limit", () => {
    expect(chunkSizeFor(undefined)).toBe(8 * 1024 * 1024);
    expect(chunkSizeFor("512K")).toBe(512 * 1024);
    expect(chunkSizeFor("16M")).toBe(8 * 1024 * 1024);
    expect(chunkSizeFor("Infinity")).toBe(8 * 1024 * 1024);
    expect(chunkSizeFor("nonsense")).toBe(512 * 1024);
  });

  it("formats labels, sizes and durations", () => {
    expect(folderLabel({ name: null, files: [{ name: "dir/a.txt" } as never] })).toBe("a.txt");
    expect(
      folderLabel({ name: null, files: [{ name: "pics/a" }, { name: "pics/b" }] as never })
    ).toBe("pics");
    expect(folderLabel({ name: null, files: [{ name: "a" }, { name: "b" }] as never })).toBe(
      "2 files"
    );
    expect(folderLabel({ name: "Mine", files: [] })).toBe("Mine");
    expect(archiveName('a/b:"c"')).toBe("a-b-c-.zip");
    expect(formatBytes(1536)).toBe("1.50 KB");
    expect(formatDuration(2 * day + 4 * 3600_000)).toBe("2 d 4 h");
  });
});

describe("file drop store", () => {
  let root: string;
  let database: Database;
  let clock: number;
  let store: DropStore;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "omni-drops-"));
    database = new Database(":memory:");
    database.run("PRAGMA foreign_keys = ON");
    migrateDatabase(database);
    clock = 1_000_000;
    store = createDropStore({ database, root, ttlMs: 3 * day, now: () => clock });
  });

  afterEach(async () => {
    database.close();
    await rm(root, { recursive: true, force: true });
  });

  it("uploads a file in chunks and resumes at the received offset", async () => {
    const folder = await store.createFolder();
    const [file] = await store.addFiles(folder.id, [{ name: "hello.txt", size: 11 }]);
    expect(file.complete).toBe(false);

    await store.writeChunk(file.id, 0, stream("hello", " "));
    await expect(store.writeChunk(file.id, 0, stream("x"))).rejects.toMatchObject({
      status: 409,
      received: 6,
    });
    const done = await store.writeChunk(file.id, 6, stream("world"));
    expect(done.complete).toBe(true);
    expect(await readFile(store.filePath(done), "utf8")).toBe("hello world");
  });

  it("refuses bytes past the declared size", async () => {
    const folder = await store.createFolder();
    const [file] = await store.addFiles(folder.id, [{ name: "a", size: 2 }]);
    await expect(store.writeChunk(file.id, 0, stream("abc"))).rejects.toBeInstanceOf(DropError);
  });

  it("renames duplicates when files are added to a folder", async () => {
    const folder = await store.createFolder();
    await store.addFiles(folder.id, [{ name: "a.txt", size: 0 }]);
    const added = await store.addFiles(folder.id, [
      { name: "a.txt", size: 0 },
      { name: "a.txt", size: 0 },
    ]);
    expect(added.map((file) => file.name)).toEqual(["a (2).txt", "a (3).txt"]);
    expect(added.every((file) => file.complete)).toBe(true);
  });

  it("expires folders after the last update, and adding files restarts the time", async () => {
    const old = await store.createFolder();
    await store.addFiles(old.id, [{ name: "a", size: 0 }]);
    const fresh = await store.createFolder();
    await store.addFiles(fresh.id, [{ name: "b", size: 0 }]);

    clock += 2 * day;
    await store.addFiles(fresh.id, [{ name: "c", size: 0 }]);
    expect(store.getFolder(fresh.id)?.expiresAt).toBe(clock + 3 * day);

    clock += 1.5 * day;
    await store.cleanup();
    expect(store.getFolder(old.id)).toBeNull();
    expect(store.getFolder(fresh.id)?.files).toHaveLength(2);
    expect(await readdir(root)).toEqual([fresh.id]);
  });

  it("removes stale unfinished uploads and unknown directories", async () => {
    const folder = await store.createFolder();
    const [done, partial] = await store.addFiles(folder.id, [
      { name: "done", size: 0 },
      { name: "partial", size: 10 },
    ]);
    await mkdir(join(root, "orphan"));

    clock += 1.5 * day;
    store.updateFolder(folder.id, { keep: true });
    await store.cleanup();
    expect(store.getFile(done.id)).not.toBeNull();
    expect(store.getFile(partial.id)).toBeNull();
    expect(await readdir(root)).toEqual([folder.id]);
  });

  it("deletes a folder when its last file is deleted", async () => {
    const folder = await store.createFolder("Stuff");
    const [file] = await store.addFiles(folder.id, [{ name: "a", size: 0 }]);
    expect(await store.deleteFile(file.id)).toBe(true);
    expect(store.getFolder(folder.id)).toBeNull();
  });
});
