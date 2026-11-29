/** The image types that the media endpoint accepts. */
const UPLOAD_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);

/** Images larger than this on the longest edge are scaled down before upload. */
const MAX_EDGE = 2560;

/** Markdown that marks an image while it uploads. */
export function placeholder(label: string) {
  return `![Uploading ${label.replace(/[[\]]/g, "")}…]()`;
}

/**
 * Insert `snippet` in place of `text[start, end)` as its own paragraph.
 * Returns the new text and the cursor position after the insertion.
 */
export function insertBlock(text: string, start: number, end: number, snippet: string) {
  const before = text.slice(0, start);
  const after = text.slice(end);
  const prefix =
    before === "" || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  const suffix = after.startsWith("\n\n") ? "" : after.startsWith("\n") ? "\n" : "\n\n";
  const inserted = prefix + snippet + suffix;
  return { text: before + inserted + after, cursor: before.length + inserted.length };
}

/**
 * Replace the first `search` in `text`. Returns null if `search` is not there, for example
 * because the user deleted the placeholder while the image uploaded.
 */
export function replaceOnce(text: string, search: string, replacement: string) {
  const index = text.indexOf(search);
  if (index < 0) return null;
  return {
    text: text.slice(0, index) + replacement + text.slice(index + search.length),
    index,
    /** How far text after the replacement moved. */
    delta: replacement.length - search.length,
  };
}

/** The URLs of the Markdown images in `text`, in order, without duplicates. */
export function imageUrls(text: string) {
  const urls = new Set<string>();
  for (const match of text.matchAll(/!\[[^\]]*\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
    if (/^https?:\/\//.test(match[1])) urls.add(match[1]);
  }
  return [...urls];
}

/**
 * Get an image ready to upload. JPEG photos are encoded again, which removes metadata such as
 * the GPS location. Large images are scaled down. Types that the server does not accept, such
 * as HEIC, are converted to JPEG when the browser can read them. GIFs are not changed, so that
 * animation is kept.
 */
export async function prepareImage(file: File): Promise<File> {
  if (file.type === "image/gif") return file;
  const supported = UPLOAD_TYPES.has(file.type);

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    if (supported) return file;
    throw new Error("This browser cannot read the image. Use PNG, JPEG, GIF or WebP.");
  }

  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  if (scale === 1 && supported && file.type !== "image/jpeg") {
    bitmap.close();
    return file;
  }

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();

  const type = file.type === "image/png" ? "image/png" : "image/jpeg";
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.85));
  if (!blob) {
    if (supported) return file;
    throw new Error("Could not convert the image.");
  }
  const stem = (file.name || "image").replace(/\.[^.]*$/, "");
  return new File([blob], `${stem}.${type === "image/png" ? "png" : "jpg"}`, { type });
}
