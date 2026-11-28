<script lang="ts">
  import { onMount } from "svelte";
  import { base } from "$app/paths";

  type JournalState = {
    date: string;
    url: string;
    deleted: boolean;
    post: {
      url: string;
      content: string;
      category: string[];
      draft: boolean;
      updated: string | null;
    } | null;
  };

  let journal = $state<JournalState | null>(null);
  let content = $state("");
  let tags = $state("");
  let draft = $state(false);
  let error = $state("");
  let notice = $state("");
  let loading = $state(true);
  let saving = $state(false);
  let saved = $state({ content: "", tags: "", draft: false });

  const dirty = $derived(content !== saved.content || tags !== saved.tags || draft !== saved.draft);
  const heading = $derived(
    journal
      ? new Date(`${journal.date}T12:00:00`).toLocaleDateString(undefined, {
          weekday: "long",
          year: "numeric",
          month: "long",
          day: "numeric",
        })
      : ""
  );

  onMount(() => {
    void load();
    const warn = (event: BeforeUnloadEvent) => {
      if (dirty) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  });

  function apply(state: JournalState) {
    journal = state;
    content = state.post?.content ?? "";
    tags = state.post?.category.join(", ") ?? "";
    draft = state.post?.draft ?? false;
    saved = { content, tags, draft };
  }

  async function load() {
    if (dirty && !confirm("Discard your unsaved changes and reload?")) return;
    loading = true;
    error = "";
    notice = "";
    try {
      const response = await fetch(`${base}/api/journal`);
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "Could not load the journal.");
      apply(result as JournalState);
    } catch (cause) {
      error = cause instanceof Error ? cause.message : "Could not load the journal.";
    } finally {
      loading = false;
    }
  }

  async function save(event?: SubmitEvent) {
    event?.preventDefault();
    if (!journal || saving) return;
    saving = true;
    error = "";
    notice = "";
    const created = !journal.post;
    try {
      const response = await fetch(`${base}/api/journal`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          date: journal.date,
          content,
          category: tags.split(","),
          draft,
          expectedUpdated: journal.post?.updated ?? null,
          expectedNew: created,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "Could not save the journal.");
      apply(result as JournalState);
      notice = created ? "Journal created." : "Journal saved.";
    } catch (cause) {
      error = cause instanceof Error ? cause.message : "Could not save the journal.";
    } finally {
      saving = false;
    }
  }

  function shortcut(event: KeyboardEvent) {
    if ((event.metaKey || event.ctrlKey) && event.key === "s") {
      event.preventDefault();
      void save();
    }
  }
</script>

<svelte:window onkeydown={shortcut} />

<section class="journal">
  {#if loading && !journal}
    <p class="empty">Loading today's journal…</p>
  {:else if journal}
    <header>
      <div>
        <h2>{heading}</h2>
        <p class="meta">
          {#if journal.deleted}
            Deleted
          {:else if journal.post}
            {journal.post.draft ? "Draft" : "Published"}
            {#if journal.post.updated}· Updated {new Date(
                journal.post.updated
              ).toLocaleString()}{/if}
          {:else}
            Not created yet
          {/if}
          {#if dirty}<span class="unsaved">· Unsaved changes</span>{/if}
        </p>
      </div>
      <div class="header-actions">
        {#if journal.post}
          <a href={journal.post.url} target="_blank" rel="noopener noreferrer">View on site ↗</a>
        {/if}
        <button type="button" onclick={load} disabled={loading || saving}
          >{loading ? "Loading…" : "Reload"}</button
        >
      </div>
    </header>

    {#if journal.deleted}
      <p class="notice">
        Today's journal was deleted. Restore it on the site before you edit it here.
      </p>
    {:else}
      <form onsubmit={save}>
        <label
          >Text <span>(Markdown)</span>
          <textarea
            bind:value={content}
            required
            spellcheck="true"
            placeholder="What happened today?"></textarea></label
        >
        <label
          >Tags <span>(comma-separated)</span><input
            bind:value={tags}
            autocomplete="off"
            placeholder="Cloudflare, Svelte"
          /></label
        >
        <div class="footer">
          <label class="check"><input type="checkbox" bind:checked={draft} /> Draft</label>
          <button type="submit" disabled={saving || !content.trim() || (!dirty && !!journal.post)}
            >{saving ? "Saving…" : journal.post ? "Save" : "Create journal"}</button
          >
        </div>
      </form>
    {/if}
  {/if}
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#if notice}<p class="success" role="status">{notice}</p>{/if}
</section>

<style>
  .journal {
    max-width: 860px;
    display: grid;
    gap: 14px;
  }
  header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }
  h2 {
    margin: 0;
    font-size: 15px;
  }
  .meta,
  .empty {
    color: var(--faint);
    font-size: 12px;
  }
  .unsaved {
    color: var(--amber);
  }
  .header-actions {
    display: flex;
    align-items: center;
    gap: 12px;
    font-size: 12px;
  }
  .header-actions a {
    color: var(--green);
  }
  form {
    padding: 20px;
    display: grid;
    gap: 14px;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--paper);
  }
  label {
    display: grid;
    gap: 6px;
    font-size: 12px;
    font-weight: 600;
  }
  label span {
    color: var(--faint);
    font-weight: 400;
  }
  textarea,
  input:not([type="checkbox"]) {
    min-width: 0;
    padding: 8px 10px;
    border: 1px solid var(--line-strong);
    border-radius: 6px;
    background: white;
    font-size: 13px;
  }
  textarea {
    min-height: 50vh;
    resize: vertical;
    font-family: var(--mono);
    line-height: 1.6;
  }
  input:not([type="checkbox"]) {
    height: 38px;
  }
  .footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .check {
    display: flex;
    align-items: center;
    gap: 6px;
    font-weight: 400;
  }
  button {
    min-height: 34px;
    padding: 0 12px;
    border: 1px solid var(--line-strong);
    border-radius: 6px;
    background: white;
    font-size: 12px;
  }
  form button {
    height: 38px;
    padding: 0 18px;
    border-color: var(--ink);
    background: var(--ink);
    color: white;
    font-weight: 600;
  }
  .notice,
  .error,
  .success {
    padding: 10px;
    border-radius: 6px;
    font-size: 12px;
  }
  .notice {
    background: var(--amber-soft);
    color: var(--amber);
  }
  .error {
    background: var(--red-soft);
    color: var(--red);
  }
  .success {
    background: var(--green-soft);
    color: var(--green);
  }
</style>
