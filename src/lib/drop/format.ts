import type { DropFolder } from "./types";

const units = ["B", "KB", "MB", "GB", "TB"];

export function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const digits = unit === 0 || value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

/** Short relative duration, such as "2 d 4 h", "3 h 10 min" or "5 min". */
export function formatDuration(ms: number) {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${Math.max(1, minutes)} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days} d ${hours % 24} h` : `${days} d`;
}

/** The name to show for a drop. A drop with one file shows as that file. */
export function folderLabel(folder: Pick<DropFolder, "name" | "files">) {
  if (folder.name) return folder.name;
  if (folder.files.length === 1) return folder.files[0].name.split("/").pop() ?? "File";
  const roots = new Set(folder.files.map((file) => file.name.split("/")[0]));
  if (roots.size === 1 && folder.files.every((file) => file.name.includes("/"))) {
    return [...roots][0];
  }
  return `${folder.files.length} files`;
}

/** File name for an archive download, with characters that file systems reject removed. */
export function archiveName(label: string) {
  // oxlint-disable-next-line no-control-regex -- strip control characters from names
  const clean = label.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-").trim();
  return `${clean || "drop"}.zip`;
}

const previewTypes =
  /^(image\/(png|jpeg|gif|webp|avif|bmp)|video\/(mp4|webm|ogg|quicktime)|audio\/[\w.+-]+|application\/pdf|text\/plain)$/;

/**
 * The content type to use when a file opens in the browser, or null if it must download.
 * HTML, SVG and other types that can run scripts are never shown inline.
 */
export function inlineType(mimeType: string, name = "") {
  const type = mimeType.toLowerCase().split(";")[0].trim();
  if (previewTypes.test(type)) return type;
  if (/^text\/(markdown|csv|x-[\w-]+)$/.test(type)) return "text/plain";
  if (!type && /\.(txt|md|log|csv|json|ya?ml|toml)$/i.test(name)) return "text/plain";
  return null;
}
