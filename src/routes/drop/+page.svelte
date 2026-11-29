<script lang="ts">
  import { onMount } from "svelte";
  import { base } from "$app/paths";
  import Icon from "$lib/Icon.svelte";
  import type { DropFile, DropFolder, DropListing } from "$lib/drop/types";
  import { folderLabel, formatBytes, formatDuration, inlineType } from "$lib/drop/format";

  type Pending = { file: File; path: string };
  type Task = {
    key: string;
    fileId: string;
    folderId: string;
    file: File;
    name: string;
    /** Bytes the server confirmed. */
    sent: number;
    /** Bytes sent, including the chunk in progress. */
    progress: number;
    status: "queued" | "uploading" | "done" | "error";
    error: string;
    xhr: XMLHttpRequest | null;
    canceled: boolean;
  };

  const maxParallel = 3;
  const maxRetries = 5;

  let listing = $state<DropListing | null>(null);
  let tasks = $state<Task[]>([]);
  let error = $state("");
  let notice = $state("");
  let now = $state(Date.now());
  let rate = $state(0);
  /** "new" while files are over the page, a folder id while they are over that folder. */
  let dragTarget = $state<string | null>(null);
  let pickTarget: string | null = null;
  let renaming = $state<string | null>(null);
  let renameValue = $state("");
  let fileInput: HTMLInputElement;
  let dirInput: HTMLInputElement;

  const folders = $derived(listing?.folders ?? []);
  const taskByFile = $derived(new Map(tasks.map((task) => [task.fileId, task])));
  const activeTasks = $derived(
    tasks.filter((t) => t.status === "queued" || t.status === "uploading")
  );
  const uploadTotal = $derived(tasks.reduce((sum, task) => sum + task.file.size, 0));
  const uploadDone = $derived(tasks.reduce((sum, task) => sum + task.progress, 0));
  const ttlDays = $derived(Math.round((listing?.ttlMs ?? 0) / 86_400_000));
  const dragFolder = $derived(
    dragTarget && dragTarget !== "new" ? folders.find((f) => f.id === dragTarget) : undefined
  );

  async function api<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`${base}${path}`, {
      ...init,
      headers: init?.body ? { "content-type": "application/json" } : undefined,
    });
    if (response.status === 204) return undefined as T;
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.message || `Request failed (${response.status}).`);
    return result as T;
  }

  function fail(cause: unknown, fallback: string) {
    error = cause instanceof Error ? cause.message : fallback;
    notice = "";
  }

  let refreshing: Promise<void> | null = null;
  function refresh() {
    refreshing ??= api<DropListing>("/api/drop")
      .then((result) => {
        listing = result;
      })
      .catch((cause) => fail(cause, "Could not load the drops."))
      .finally(() => (refreshing = null));
    return refreshing;
  }

  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  function refreshSoon() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => void refresh(), 300);
  }

  onMount(() => {
    void refresh();
    const poll = setInterval(() => {
      now = Date.now();
      if (document.visibilityState === "visible") void refresh();
    }, 5000);
    const onVisible = () => document.visibilityState === "visible" && void refresh();
    document.addEventListener("visibilitychange", onVisible);

    let lastBytes = 0;
    const meter = setInterval(() => {
      const bytes = tasks.reduce((sum, task) => sum + task.progress, 0);
      const delta = Math.max(0, bytes - lastBytes);
      lastBytes = bytes;
      rate = activeTasks.length ? rate * 0.6 + delta * 0.4 : 0;
    }, 1000);

    const warn = (event: BeforeUnloadEvent) => {
      if (activeTasks.length) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      clearInterval(poll);
      clearInterval(meter);
      clearTimeout(refreshTimer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("beforeunload", warn);
    };
  });

  // Uploads

  async function startUpload(pending: Pending[], folderId: string | null) {
    if (!pending.length) return;
    error = "";
    try {
      const id =
        folderId ?? (await api<DropFolder>("/api/drop", { method: "POST", body: "{}" })).id;
      const created = await api<DropFile[]>(`/api/drop/folders/${id}/files`, {
        method: "POST",
        body: JSON.stringify({
          files: pending.map(({ file, path }) => ({
            name: path,
            size: file.size,
            mimeType: file.type,
            lastModified: file.lastModified,
          })),
        }),
      });
      created.forEach((record, index) => {
        tasks.push({
          key: crypto.randomUUID(),
          fileId: record.id,
          folderId: id,
          file: pending[index].file,
          name: record.name,
          sent: 0,
          progress: 0,
          status: record.complete ? "done" : "queued",
          error: "",
          xhr: null,
          canceled: false,
        });
      });
      await refresh();
      pump();
    } catch (cause) {
      fail(cause, "Could not start the upload.");
    }
  }

  function pump() {
    let free = maxParallel - tasks.filter((task) => task.status === "uploading").length;
    for (const task of tasks) {
      if (free <= 0) break;
      if (task.status !== "queued") continue;
      free--;
      void run(task);
    }
  }

  function sendChunk(task: Task, offset: number, chunk: Blob) {
    return new Promise<{ status: number; body: Partial<DropFile> & { message?: string } }>(
      (resolve, reject) => {
        const xhr = new XMLHttpRequest();
        task.xhr = xhr;
        xhr.open("PUT", `${base}/api/drop/files/${task.fileId}?offset=${offset}`);
        xhr.setRequestHeader("content-type", "application/octet-stream");
        xhr.responseType = "json";
        xhr.upload.onprogress = (event) => (task.progress = offset + event.loaded);
        xhr.onload = () => resolve({ status: xhr.status, body: xhr.response ?? {} });
        xhr.onerror = () => reject(new Error("The network connection failed."));
        xhr.onabort = () => reject(new Error("Canceled."));
        xhr.send(chunk);
      }
    );
  }

  async function run(task: Task) {
    task.status = "uploading";
    task.error = "";
    const chunkSize = listing?.chunkSize ?? 512 * 1024;
    let retries = 0;
    try {
      while (task.sent < task.file.size) {
        const offset = task.sent;
        try {
          const result = await sendChunk(
            task,
            offset,
            task.file.slice(offset, Math.min(task.file.size, offset + chunkSize))
          );
          if (result.status === 409 && typeof result.body.received === "number") {
            task.sent = result.body.received;
          } else if (result.status >= 200 && result.status < 300) {
            task.sent = result.body.received ?? offset + chunkSize;
            retries = 0;
          } else if (result.status === 404) {
            throw Object.assign(new Error("The file was deleted on the server."), { fatal: true });
          } else {
            throw new Error(result.body.message || `Upload failed (${result.status}).`);
          }
          task.progress = task.sent;
        } catch (cause) {
          if (task.canceled || (cause as { fatal?: boolean }).fatal || ++retries > maxRetries) {
            throw cause;
          }
          // Wait, then resume from the byte count the server has.
          await new Promise((resolve) => setTimeout(resolve, 1000 * retries));
          if (task.canceled) throw cause;
          const file = await api<DropFile>(`/api/drop/files/${task.fileId}`).catch(() => null);
          if (file) task.sent = task.progress = file.received;
        }
      }
      task.status = "done";
      task.progress = task.file.size;
      refreshSoon();
    } catch (cause) {
      if (task.canceled) return;
      task.status = "error";
      task.progress = task.sent;
      task.error = cause instanceof Error ? cause.message : "Upload failed.";
    } finally {
      task.xhr = null;
      pump();
    }
  }

  function retry(task: Task) {
    task.status = "queued";
    pump();
  }

  async function cancel(task: Task) {
    task.canceled = true;
    task.xhr?.abort();
    tasks = tasks.filter((item) => item !== task);
    await api(`/api/drop/files/${task.fileId}`, { method: "DELETE" }).catch(() => undefined);
    void refresh();
  }

  function cancelAll() {
    if (!confirm(`Cancel ${activeTasks.length} unfinished uploads?`)) return;
    for (const task of activeTasks) void cancel(task);
  }

  function clearFinished() {
    tasks = tasks.filter((task) => task.status !== "done");
  }

  // File sources

  function readEntries(reader: FileSystemDirectoryReader) {
    return new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
  }

  async function walk(entry: FileSystemEntry, out: Pending[]) {
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) =>
        (entry as FileSystemFileEntry).file(resolve, reject)
      );
      out.push({ file, path: entry.fullPath.replace(/^\//, "") || file.name });
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      // readEntries returns results in batches until it returns an empty list.
      for (let batch = await readEntries(reader); batch.length; batch = await readEntries(reader)) {
        for (const child of batch) await walk(child, out);
      }
    }
  }

  async function filesFromTransfer(transfer: DataTransfer) {
    // Entries must be read in the event handler, before the first await.
    const items = [...transfer.items].filter((item) => item.kind === "file");
    const entries = items.map((item) => item.webkitGetAsEntry?.() ?? item.getAsFile());
    const out: Pending[] = [];
    for (const entry of entries) {
      if (!entry) continue;
      if (entry instanceof File) out.push({ file: entry, path: entry.name });
      else await walk(entry, out);
    }
    if (!out.length) for (const file of transfer.files) out.push({ file, path: file.name });
    return out;
  }

  function hasFiles(event: DragEvent) {
    return event.dataTransfer?.types.includes("Files") ?? false;
  }

  function targetOf(event: Event) {
    const element =
      event.target instanceof Element ? event.target.closest("[data-drop-folder]") : null;
    return element?.getAttribute("data-drop-folder") ?? "new";
  }

  let dragTimer: ReturnType<typeof setTimeout> | undefined;
  function onDragOver(event: DragEvent) {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer!.dropEffect = "copy";
    dragTarget = targetOf(event);
    // dragleave is unreliable over child elements, so clear the state when dragover stops.
    clearTimeout(dragTimer);
    dragTimer = setTimeout(() => (dragTarget = null), 150);
  }

  async function onDrop(event: DragEvent) {
    if (!hasFiles(event)) return;
    event.preventDefault();
    const target = targetOf(event);
    dragTarget = null;
    const pending = await filesFromTransfer(event.dataTransfer!);
    await startUpload(pending, target === "new" ? null : target);
  }

  function pick(target: string | null, directory = false) {
    pickTarget = target;
    (directory ? dirInput : fileInput).click();
  }

  function onPicked(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const pending = [...(input.files ?? [])].map((file) => ({
      file,
      path: file.webkitRelativePath || file.name,
    }));
    input.value = "";
    void startUpload(pending, pickTarget);
  }

  function onPaste(event: ClipboardEvent) {
    const target = event.target;
    if (target instanceof Element && target.closest("input, textarea, [contenteditable]")) return;
    const data = event.clipboardData;
    if (!data) return;
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    const files = [...data.files];
    if (files.length) {
      event.preventDefault();
      void startUpload(
        files.map((file, index) => ({
          file,
          // Pasted images are often all named "image.png".
          path:
            file.name === "image.png"
              ? `pasted-${stamp}${index ? `-${index}` : ""}.png`
              : file.name,
        })),
        null
      );
      return;
    }
    const text = data.getData("text/plain");
    if (text) {
      event.preventDefault();
      const file = new File([text], `pasted-${stamp}.txt`, { type: "text/plain" });
      void startUpload([{ file, path: file.name }], null);
    }
  }

  // Folder and file actions

  function fileUrl(file: DropFile, inline = false) {
    const name = encodeURIComponent(file.name.split("/").pop() ?? "file");
    return `${base}/api/drop/files/${file.id}/${name}${inline ? "?inline" : ""}`;
  }

  function archiveUrl(folder: DropFolder) {
    return `${base}/api/drop/folders/${folder.id}/archive`;
  }

  function isFolder(folder: DropFolder) {
    return folder.files.length !== 1 || folder.name !== null;
  }

  async function copyLink(path: string) {
    const url = new URL(path, location.origin).href;
    try {
      await navigator.clipboard.writeText(url);
      notice = "Link copied.";
      error = "";
    } catch {
      prompt("Copy this link:", url);
    }
  }

  async function keep(folder: DropFolder) {
    try {
      await api(`/api/drop/folders/${folder.id}`, {
        method: "PATCH",
        body: JSON.stringify({ keep: true }),
      });
      await refresh();
    } catch (cause) {
      fail(cause, "Could not extend the drop.");
    }
  }

  function startRename(folder: DropFolder) {
    renaming = folder.id;
    renameValue = folder.name ?? folderLabel(folder);
  }

  async function saveRename(folder: DropFolder) {
    if (renaming !== folder.id) return;
    renaming = null;
    const name = renameValue.trim();
    if (name === (folder.name ?? folderLabel(folder))) return;
    try {
      await api(`/api/drop/folders/${folder.id}`, {
        method: "PATCH",
        body: JSON.stringify({ name: name || null }),
      });
      await refresh();
    } catch (cause) {
      fail(cause, "Could not rename the drop.");
    }
  }

  function renameKey(event: KeyboardEvent, folder: DropFolder) {
    if (event.key === "Enter") void saveRename(folder);
    if (event.key === "Escape") renaming = null;
  }

  async function removeFolder(folder: DropFolder) {
    if (!confirm(`Delete “${folderLabel(folder)}” and all of its files?`)) return;
    for (const task of tasks.filter((t) => t.folderId === folder.id)) {
      task.canceled = true;
      task.xhr?.abort();
    }
    tasks = tasks.filter((task) => task.folderId !== folder.id);
    try {
      await api(`/api/drop/folders/${folder.id}`, { method: "DELETE" });
      await refresh();
    } catch (cause) {
      fail(cause, "Could not delete the drop.");
    }
  }

  async function removeFile(file: DropFile) {
    const task = taskByFile.get(file.id);
    if (task && task.status !== "done") return cancel(task);
    if (!confirm(`Delete “${file.name}”?`)) return;
    try {
      await api(`/api/drop/files/${file.id}`, { method: "DELETE" });
      tasks = tasks.filter((item) => item.fileId !== file.id);
      await refresh();
    } catch (cause) {
      fail(cause, "Could not delete the file.");
    }
  }

  function fileProgress(file: DropFile) {
    const task = taskByFile.get(file.id);
    // The local count is newer than the last server listing.
    return task ? Math.max(task.progress, file.received) : file.received;
  }

  function folderSize(folder: DropFolder) {
    return folder.files.reduce((sum, file) => sum + file.size, 0);
  }

  function folderComplete(folder: DropFolder) {
    return folder.files.some((file) => file.complete);
  }

  function dirOf(name: string) {
    const slash = name.lastIndexOf("/");
    return slash < 0 ? "" : name.slice(0, slash + 1);
  }

  function baseOf(name: string) {
    return name.slice(name.lastIndexOf("/") + 1);
  }
</script>

<svelte:window ondragover={onDragOver} ondrop={onDrop} onpaste={onPaste} />

<input bind:this={fileInput} type="file" multiple hidden onchange={onPicked} />
<input bind:this={dirInput} type="file" webkitdirectory hidden onchange={onPicked} />

<section class="drop">
  <div
    class="zone"
    class:over={dragTarget === "new"}
    role="button"
    tabindex="0"
    onclick={() => pick(null)}
    onkeydown={(event) => (event.key === "Enter" || event.key === " ") && pick(null)}
  >
    <Icon name="upload" />
    <p><strong>Drop files or folders here</strong> to start a new drop.</p>
    <p class="hint">
      You can also paste files or text. Drop files on an existing drop to add them to it.
    </p>
    <div class="zone-actions">
      <button
        type="button"
        onclick={(event) => {
          event.stopPropagation();
          pick(null);
        }}>Choose files</button
      >
      <button
        type="button"
        onclick={(event) => {
          event.stopPropagation();
          pick(null, true);
        }}>Choose folder</button
      >
    </div>
  </div>

  {#if tasks.length}
    <div class="uploads" aria-live="polite">
      <div class="uploads-head">
        <strong>
          {#if activeTasks.length}
            Uploading {activeTasks.length} file{activeTasks.length === 1 ? "" : "s"}
          {:else}
            Uploads finished
          {/if}
        </strong>
        <span class="meta">
          {formatBytes(uploadDone)} of {formatBytes(uploadTotal)}
          {#if activeTasks.length && rate > 0}
            · {formatBytes(rate)}/s · {formatDuration(((uploadTotal - uploadDone) / rate) * 1000)} left
          {/if}
        </span>
        <span class="spacer"></span>
        {#if activeTasks.length}
          <button type="button" class="small" onclick={cancelAll}>Cancel all</button>
        {/if}
        {#if tasks.some((task) => task.status === "done")}
          <button type="button" class="small" onclick={clearFinished}>Clear finished</button>
        {/if}
      </div>
      <progress max={uploadTotal || 1} value={uploadDone}></progress>
      {#each tasks.filter((task) => task.status === "error") as task (task.key)}
        <div class="upload-error" role="alert">
          <span><strong>{task.name}</strong>: {task.error}</span>
          <button type="button" class="small" onclick={() => retry(task)}>
            <Icon name="retry" /> Retry
          </button>
          <button type="button" class="small" onclick={() => cancel(task)}>Remove</button>
        </div>
      {/each}
    </div>
  {/if}

  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#if notice}<p class="success" role="status">{notice}</p>{/if}

  {#if listing}
    <p class="summary">
      {folders.length} drop{folders.length === 1 ? "" : "s"} · {formatBytes(listing.usedBytes)} used
      {#if listing.freeBytes !== null}· {formatBytes(listing.freeBytes)} free{/if}
      · Drops expire {ttlDays} day{ttlDays === 1 ? "" : "s"} after the last change.
    </p>
  {:else if !error}
    <p class="summary">Loading…</p>
  {/if}

  <div class="folders">
    {#each folders as folder (folder.id)}
      {@const label = folderLabel(folder)}
      {@const left = folder.expiresAt - now}
      {@const single = !isFolder(folder) ? folder.files[0] : null}
      <article class="folder" class:over={dragTarget === folder.id} data-drop-folder={folder.id}>
        <header>
          <span class="kind"><Icon name={single ? "file" : "folder"} /></span>
          <div class="title">
            {#if renaming === folder.id}
              <!-- svelte-ignore a11y_autofocus -->
              <input
                class="rename"
                bind:value={renameValue}
                autofocus
                aria-label="Drop name"
                onkeydown={(event) => renameKey(event, folder)}
                onblur={() => saveRename(folder)}
              />
            {:else}
              <h2 title={label}>{label}</h2>
            {/if}
            <p class="meta">
              {single
                ? formatBytes(folderSize(folder))
                : `${folder.files.length} file${folder.files.length === 1 ? "" : "s"} · ${formatBytes(folderSize(folder))}`}
              ·
              <span class:soon={left < 12 * 3_600_000}
                ><Icon name="clock" /> expires in {formatDuration(left)}</span
              >
            </p>
          </div>
          <div class="actions">
            {#if single}
              {#if single.complete}
                <a class="button primary" href={fileUrl(single)} download>
                  <Icon name="download" /> Download
                </a>
              {/if}
            {:else if folderComplete(folder)}
              <a class="button primary" href={archiveUrl(folder)} download>
                <Icon name="download" /> Download .zip
              </a>
            {/if}
            <button type="button" title="Add files to this drop" onclick={() => pick(folder.id)}>
              <Icon name="plus" /> Add
            </button>
            <button
              type="button"
              class="icon"
              title="Copy download link"
              aria-label="Copy download link"
              onclick={() => copyLink(single ? fileUrl(single) : archiveUrl(folder))}
              ><Icon name="url" /></button
            >
            <button
              type="button"
              class="icon"
              title={`Rename`}
              aria-label="Rename"
              onclick={() => startRename(folder)}><Icon name="pencil" /></button
            >
            <button
              type="button"
              class="icon"
              title={`Keep for ${ttlDays} more day${ttlDays === 1 ? "" : "s"}`}
              aria-label="Extend expiry"
              onclick={() => keep(folder)}><Icon name="clock" /></button
            >
            <button
              type="button"
              class="icon danger"
              title="Delete drop"
              aria-label="Delete drop"
              onclick={() => removeFolder(folder)}><Icon name="trash" /></button
            >
          </div>
        </header>

        {#if single && !single.complete}
          <progress max={single.size} value={fileProgress(single)}></progress>
        {/if}

        {#if !single && folder.files.length}
          <ul>
            {#each folder.files as file (file.id)}
              {@const task = taskByFile.get(file.id)}
              <li>
                <Icon name="file" />
                <span class="name" title={file.name}>
                  {#if dirOf(file.name)}<span class="dir">{dirOf(file.name)}</span>{/if}{baseOf(
                    file.name
                  )}
                </span>
                {#if file.complete}
                  <span class="size">{formatBytes(file.size)}</span>
                  {#if inlineType(file.mimeType, file.name)}
                    <a
                      class="icon"
                      href={fileUrl(file, true)}
                      target="_blank"
                      rel="noopener"
                      title="Open in browser"
                      aria-label={`Open ${file.name}`}><Icon name="eye" /></a
                    >
                  {/if}
                  <a
                    class="icon"
                    href={fileUrl(file)}
                    download
                    title="Download"
                    aria-label={`Download ${file.name}`}><Icon name="download" /></a
                  >
                  <button
                    type="button"
                    class="icon"
                    title="Copy download link"
                    aria-label={`Copy link to ${file.name}`}
                    onclick={() => copyLink(fileUrl(file))}><Icon name="url" /></button
                  >
                {:else}
                  <progress max={file.size} value={fileProgress(file)}></progress>
                  <span class="size">
                    {#if task?.status === "error"}
                      Failed
                    {:else if task?.status === "queued"}
                      Waiting
                    {:else if !task}
                      {formatBytes(file.received)} of {formatBytes(file.size)}
                    {:else}
                      {Math.floor((fileProgress(file) / (file.size || 1)) * 100)}%
                    {/if}
                  </span>
                {/if}
                <button
                  type="button"
                  class="icon danger"
                  title={file.complete ? "Delete file" : "Cancel upload"}
                  aria-label={`Delete ${file.name}`}
                  onclick={() => removeFile(file)}><Icon name="close" /></button
                >
              </li>
            {/each}
          </ul>
        {/if}
      </article>
    {:else}
      {#if listing}<p class="empty">No drops yet.</p>{/if}
    {/each}
  </div>
</section>

{#if dragTarget}
  <div class="overlay" aria-hidden="true">
    <div>
      <Icon name={dragFolder ? "folder" : "upload"} />
      {#if dragFolder}
        Drop to add to <strong>{folderLabel(dragFolder)}</strong>
      {:else}
        Drop to start a new drop
      {/if}
    </div>
  </div>
{/if}

<style>
  .drop {
    max-width: 960px;
    display: grid;
    gap: 14px;
  }
  .zone {
    padding: 28px 20px;
    display: grid;
    justify-items: center;
    gap: 6px;
    border: 2px dashed var(--line-strong);
    border-radius: var(--radius);
    background: var(--paper);
    color: var(--muted);
    text-align: center;
    cursor: pointer;
    transition:
      border-color 0.12s,
      background 0.12s;
  }
  .zone:hover,
  .zone:focus-visible,
  .zone.over {
    border-color: var(--green);
    background: var(--green-soft);
    outline: none;
  }
  .zone > :global(svg) {
    width: 28px;
    height: 28px;
    color: var(--green);
  }
  .zone strong {
    color: var(--ink);
  }
  .hint,
  .meta,
  .summary,
  .empty {
    color: var(--faint);
    font-size: 12px;
  }
  .zone-actions {
    margin-top: 8px;
    display: flex;
    gap: 8px;
  }
  button,
  .button {
    min-height: 32px;
    padding: 0 12px;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    border: 1px solid var(--line-strong);
    border-radius: 6px;
    background: white;
    color: var(--ink);
    font-size: 12px;
    text-decoration: none;
    white-space: nowrap;
  }
  button:hover,
  .button:hover {
    border-color: var(--ink);
  }
  .button.primary {
    border-color: var(--ink);
    background: var(--ink);
    color: white;
    font-weight: 600;
  }
  button.small {
    min-height: 26px;
    padding: 0 8px;
  }
  .icon {
    width: 30px;
    min-height: 30px;
    padding: 0;
    display: inline-grid;
    place-items: center;
    border: 1px solid transparent;
    border-radius: 6px;
    background: transparent;
    color: var(--muted);
  }
  .icon:hover {
    border-color: var(--line-strong);
    background: white;
    color: var(--ink);
  }
  .icon.danger:hover {
    color: var(--red);
  }
  .uploads {
    padding: 12px 14px;
    display: grid;
    gap: 8px;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--paper);
  }
  .uploads-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    font-size: 13px;
  }
  .spacer {
    flex: 1;
  }
  progress {
    width: 100%;
    height: 6px;
    appearance: none;
    border: 0;
    border-radius: 3px;
    background: var(--line);
    overflow: hidden;
  }
  progress::-webkit-progress-bar {
    background: var(--line);
  }
  progress::-webkit-progress-value {
    background: var(--green);
    transition: width 0.2s;
  }
  progress::-moz-progress-bar {
    background: var(--green);
  }
  .upload-error {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 8px;
    border-radius: 6px;
    background: var(--red-soft);
    color: var(--red);
    font-size: 12px;
  }
  .upload-error span {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .folders {
    display: grid;
    gap: 10px;
  }
  .folder {
    padding: 12px 14px;
    display: grid;
    gap: 10px;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--paper);
    transition:
      border-color 0.12s,
      box-shadow 0.12s;
  }
  .folder.over {
    border-color: var(--green);
    box-shadow: 0 0 0 3px var(--green-soft);
  }
  header {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .kind {
    width: 34px;
    height: 34px;
    display: grid;
    place-items: center;
    flex: 0 0 auto;
    border-radius: 6px;
    background: var(--green-soft);
    color: var(--green);
  }
  .title {
    flex: 1;
    min-width: 0;
  }
  h2 {
    margin: 0;
    overflow: hidden;
    font-size: 14px;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .rename {
    width: 100%;
    height: 26px;
    padding: 0 6px;
    border: 1px solid var(--line-strong);
    border-radius: 5px;
    background: white;
    font-size: 14px;
    font-weight: 600;
  }
  .meta span {
    display: inline-flex;
    align-items: center;
    gap: 3px;
  }
  .meta :global(svg) {
    width: 12px;
    height: 12px;
  }
  .soon {
    color: var(--amber);
  }
  .actions {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  ul {
    margin: 0;
    padding: 6px 0 0;
    display: grid;
    gap: 2px;
    border-top: 1px solid var(--line);
    list-style: none;
  }
  li {
    min-height: 32px;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 2px 0 4px;
    border-radius: 5px;
    font-size: 13px;
  }
  li:hover {
    background: #f3f1ea;
  }
  li > :global(svg) {
    color: var(--faint);
  }
  li progress {
    width: 120px;
    flex: 0 0 auto;
  }
  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dir {
    color: var(--faint);
  }
  .size {
    color: var(--muted);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .error,
  .success {
    padding: 10px;
    border-radius: 6px;
    font-size: 12px;
  }
  .error {
    background: var(--red-soft);
    color: var(--red);
  }
  .success {
    background: var(--green-soft);
    color: var(--green);
  }
  .overlay {
    position: fixed;
    inset: 0;
    z-index: 50;
    display: grid;
    place-items: end center;
    padding-bottom: 40px;
    pointer-events: none;
  }
  .overlay div {
    padding: 10px 16px;
    display: flex;
    align-items: center;
    gap: 8px;
    border-radius: 999px;
    background: var(--ink);
    color: white;
    font-size: 13px;
    box-shadow: 0 12px 30px rgb(27 36 31 / 25%);
  }
  @media (max-width: 820px) {
    header {
      flex-wrap: wrap;
    }
    .actions {
      width: 100%;
      flex-wrap: wrap;
    }
    li progress {
      width: 70px;
    }
  }
</style>
