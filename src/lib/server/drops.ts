import type { Database } from "bun:sqlite";
import { mkdir, open, readdir, rm, statfs, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { db } from "$lib/server/database";
import type { DropFile, DropFolder, DropListing, NewDropFile } from "$lib/drop/types";

export type { DropFile, DropFolder, DropListing, NewDropFile } from "$lib/drop/types";

const dayMs = 24 * 60 * 60 * 1000;
const maxChunkSize = 8 * 1024 * 1024;
/** An upload that gets no data for this long is removed. */
const staleUploadMs = dayMs;

export const defaultDropRoot = resolve(process.env.OMNI_DROP_PATH ?? "data/drops");

function envTtlMs() {
  const days = Number(process.env.OMNI_DROP_TTL_DAYS ?? 3);
  return (Number.isFinite(days) && days > 0 ? days : 3) * dayMs;
}

/** Parse BODY_SIZE_LIMIT the same way as adapter-node, so each chunk fits in one request. */
export function chunkSizeFor(limit: string | undefined) {
  if (limit === undefined) return maxChunkSize;
  const multiplier =
    ({ K: 1024, M: 1024 ** 2, G: 1024 ** 3 } as Record<string, number>)[
      limit[limit.length - 1]?.toUpperCase()
    ] ?? 1;
  const bytes = Number(multiplier === 1 ? limit : limit.slice(0, -1)) * multiplier;
  if (!Number.isFinite(bytes) && bytes > 0) return maxChunkSize;
  if (!(bytes > 0)) return 512 * 1024;
  return Math.max(64 * 1024, Math.min(maxChunkSize, Math.floor(bytes)));
}

/**
 * Make a safe relative path from a client file name. Directory parts are kept, so files from a
 * dropped directory keep their layout in the archive.
 */
export function sanitizeFileName(input: string) {
  const parts = input
    .replace(/\\/g, "/")
    .split("/")
    // oxlint-disable-next-line no-control-regex -- strip control characters from names
    .map((part) => part.replace(/[\u0000-\u001f\u007f]/g, "").trim())
    .filter((part) => part && part !== "." && part !== "..");
  const name = parts.join("/").slice(0, 500);
  return name || "file";
}

/** Add " (2)", " (3)", … before the extension until the name is not in use. */
export function uniqueFileName(name: string, taken: Set<string>) {
  if (!taken.has(name)) return name;
  const slash = name.lastIndexOf("/");
  const dir = name.slice(0, slash + 1);
  const base = name.slice(slash + 1);
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : "";
  for (let n = 2; ; n++) {
    const candidate = `${dir}${stem} (${n})${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export class DropError extends Error {
  constructor(
    message: string,
    public status: number,
    public received?: number
  ) {
    super(message);
  }
}

type FolderRow = { id: string; name: string | null; created_at: number; updated_at: number };
type FileRow = {
  id: string;
  folder_id: string;
  name: string;
  size: number;
  received: number;
  mime_type: string;
  last_modified: number | null;
  created_at: number;
  updated_at: number;
};

function fileRecord(row: FileRow): DropFile {
  return {
    id: row.id,
    folderId: row.folder_id,
    name: row.name,
    size: row.size,
    received: row.received,
    mimeType: row.mime_type,
    lastModified: row.last_modified,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    complete: row.received === row.size,
  };
}

export type DropStoreOptions = {
  database?: Database;
  root?: string;
  ttlMs?: number;
  now?: () => number;
};

export function createDropStore({
  database = db,
  root = defaultDropRoot,
  ttlMs = envTtlMs(),
  now = Date.now,
}: DropStoreOptions = {}) {
  /** Files that have a chunk write in progress. */
  const writing = new Set<string>();

  function folderRecord(row: FolderRow, files: DropFile[]): DropFolder {
    return {
      id: row.id,
      name: row.name,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      expiresAt: row.updated_at + ttlMs,
      files,
    };
  }

  function filePath(file: Pick<DropFile, "id" | "folderId">) {
    return join(root, file.folderId, file.id);
  }

  function touchFolder(id: string, at = now()) {
    return (
      database.run("UPDATE drop_folders SET updated_at = ? WHERE id = ?", [at, id]).changes > 0
    );
  }

  function listFolders(): DropFolder[] {
    const folders = database
      .query<FolderRow, []>("SELECT * FROM drop_folders ORDER BY updated_at DESC")
      .all();
    const files = database
      .query<FileRow, []>("SELECT * FROM drop_files ORDER BY created_at, name")
      .all();
    const byFolder = new Map<string, DropFile[]>();
    for (const row of files) {
      const list = byFolder.get(row.folder_id) ?? [];
      list.push(fileRecord(row));
      byFolder.set(row.folder_id, list);
    }
    return folders.map((row) => folderRecord(row, byFolder.get(row.id) ?? []));
  }

  function getFolder(id: string) {
    const row = database
      .query<FolderRow, [string]>("SELECT * FROM drop_folders WHERE id = ?")
      .get(id);
    if (!row) return null;
    const files = database
      .query<FileRow, [string]>(
        "SELECT * FROM drop_files WHERE folder_id = ? ORDER BY created_at, name"
      )
      .all(id)
      .map(fileRecord);
    return folderRecord(row, files);
  }

  function getFile(id: string) {
    const row = database.query<FileRow, [string]>("SELECT * FROM drop_files WHERE id = ?").get(id);
    return row ? fileRecord(row) : null;
  }

  async function freeBytes() {
    try {
      await mkdir(root, { recursive: true });
      const stats = await statfs(root);
      return stats.bavail * stats.bsize;
    } catch {
      return null;
    }
  }

  async function listing(): Promise<Omit<DropListing, "chunkSize">> {
    const folders = listFolders();
    const usedBytes = folders.reduce(
      (sum, folder) => sum + folder.files.reduce((total, file) => total + file.received, 0),
      0
    );
    return { folders, ttlMs, usedBytes, freeBytes: await freeBytes() };
  }

  async function createFolder(name?: string | null) {
    const id = crypto.randomUUID();
    const at = now();
    await mkdir(join(root, id), { recursive: true });
    database.run(
      "INSERT INTO drop_folders (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
      [id, name?.trim() || null, at, at]
    );
    return getFolder(id)!;
  }

  async function addFiles(folderId: string, files: NewDropFile[]) {
    const folder = getFolder(folderId);
    if (!folder) throw new DropError("Folder not found.", 404);
    const total = files.reduce((sum, file) => sum + file.size, 0);
    const free = await freeBytes();
    if (free !== null && total > free) {
      throw new DropError("There is not enough free disk space for these files.", 507);
    }

    const taken = new Set(folder.files.map((file) => file.name));
    const at = now();
    const rows = files.map((file) => {
      const name = uniqueFileName(sanitizeFileName(file.name), taken);
      taken.add(name);
      return {
        id: crypto.randomUUID(),
        name,
        size: file.size,
        mimeType: file.mimeType?.slice(0, 200) ?? "",
        lastModified: file.lastModified ?? null,
      };
    });

    await mkdir(join(root, folderId), { recursive: true });
    await Promise.all(rows.map((row) => writeFile(join(root, folderId, row.id), "")));

    const insert = database.prepare(
      `INSERT INTO drop_files
        (id, folder_id, name, size, received, mime_type, last_modified, created_at, updated_at)
        VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)`
    );
    database.transaction(() => {
      for (const row of rows) {
        insert.run(row.id, folderId, row.name, row.size, row.mimeType, row.lastModified, at, at);
      }
      touchFolder(folderId, at);
    })();
    return rows.map((row) => getFile(row.id)!);
  }

  /**
   * Write one chunk of a file at `offset`. The offset must equal the bytes already received, so
   * a client can resume after an error by asking for the current count.
   */
  async function writeChunk(
    fileId: string,
    offset: number,
    body: ReadableStream<Uint8Array> | null
  ) {
    const file = getFile(fileId);
    if (!file) throw new DropError("File not found.", 404);
    if (offset !== file.received) {
      throw new DropError("The upload offset does not match.", 409, file.received);
    }
    if (writing.has(fileId))
      throw new DropError("A chunk is already uploading.", 409, file.received);
    if (file.complete) return file;

    writing.add(fileId);
    let written = 0;
    let handle: Awaited<ReturnType<typeof open>> | null = null;
    try {
      handle = await open(filePath(file), "r+");
      if (body) {
        const reader = body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (offset + written + value.byteLength > file.size) {
            await reader.cancel();
            throw new DropError("The upload is larger than the file size.", 400);
          }
          await handle.write(value, 0, value.byteLength, offset + written);
          written += value.byteLength;
        }
      }
    } finally {
      await handle?.close();
      writing.delete(fileId);
      // Keep the bytes that arrived, even if the request stopped early. The client resumes there.
      if (written > 0) {
        const at = now();
        database.run("UPDATE drop_files SET received = ?, updated_at = ? WHERE id = ?", [
          offset + written,
          at,
          fileId,
        ]);
        touchFolder(file.folderId, at);
      }
    }
    return getFile(fileId)!;
  }

  async function deleteFolder(id: string) {
    const deleted = database.run("DELETE FROM drop_folders WHERE id = ?", [id]).changes > 0;
    await rm(join(root, id), { recursive: true, force: true });
    return deleted;
  }

  /** Delete a file. A folder with no files left is deleted too. */
  async function deleteFile(id: string) {
    const file = getFile(id);
    if (!file) return false;
    database.run("DELETE FROM drop_files WHERE id = ?", [id]);
    await rm(filePath(file), { force: true });
    const remaining = database
      .query<{ count: number }, [string]>(
        "SELECT COUNT(*) AS count FROM drop_files WHERE folder_id = ?"
      )
      .get(file.folderId);
    if (!remaining?.count) await deleteFolder(file.folderId);
    else touchFolder(file.folderId);
    return true;
  }

  function updateFolder(id: string, update: { name?: string | null; keep?: boolean }) {
    if (!getFolder(id)) return null;
    if (update.name !== undefined) {
      database.run("UPDATE drop_folders SET name = ? WHERE id = ?", [
        update.name?.trim().slice(0, 200) || null,
        id,
      ]);
    }
    if (update.keep) touchFolder(id);
    return getFolder(id);
  }

  /** Delete expired folders, stale unfinished uploads, and disk entries without a database row. */
  async function cleanup() {
    const at = now();
    const expired = database
      .query<{ id: string }, [number]>("SELECT id FROM drop_folders WHERE updated_at < ?")
      .all(at - ttlMs);
    for (const { id } of expired) await deleteFolder(id);

    const stale = database
      .query<{ id: string }, [number]>(
        "SELECT id FROM drop_files WHERE received < size AND updated_at < ?"
      )
      .all(at - staleUploadMs);
    for (const { id } of stale) await deleteFile(id);

    // Folders with no files can come from a client that stopped before it added files.
    const empty = database
      .query<{ id: string }, [number]>(
        `SELECT id FROM drop_folders f
          WHERE updated_at < ? AND NOT EXISTS (SELECT 1 FROM drop_files WHERE folder_id = f.id)`
      )
      .all(at - staleUploadMs);
    for (const { id } of empty) await deleteFolder(id);

    try {
      const known = new Set(
        database
          .query<{ id: string }, []>("SELECT id FROM drop_folders")
          .all()
          .map((row) => row.id)
      );
      for (const entry of await readdir(root)) {
        if (!known.has(entry)) await rm(join(root, entry), { recursive: true, force: true });
      }
    } catch {
      /* The directory does not exist yet. */
    }
    return expired.length + stale.length + empty.length;
  }

  return {
    root,
    ttlMs,
    filePath,
    listFolders,
    listing,
    getFolder,
    getFile,
    createFolder,
    addFiles,
    writeChunk,
    deleteFile,
    deleteFolder,
    updateFolder,
    cleanup,
  };
}

export type DropStore = ReturnType<typeof createDropStore>;

let store: DropStore | null = null;
export function drops() {
  store ??= createDropStore();
  return store;
}

export const dropChunkSize = chunkSizeFor(process.env.BODY_SIZE_LIMIT);

export function startDropCleanupScheduler() {
  const state = globalThis as typeof globalThis & { __omniDropCleanupStarted?: boolean };
  if (state.__omniDropCleanupStarted) return;
  state.__omniDropCleanupStarted = true;
  const run = () =>
    void drops()
      .cleanup()
      .catch((error) => console.error("File drop cleanup failed", error));
  run();
  const timer = setInterval(run, 60 * 60 * 1000);
  timer.unref?.();
}
