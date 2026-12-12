/**
 * MIME guessing from a filename or URL. Lives in shared because every surface that pre-flights a
 * post needs it: the CLI (`--dry-run` over `mediaUrls`), the dashboard composer, and anything else
 * that has to say "this .mov won't fit on X" before the API is asked.
 */

const MIME_BY_EXTENSION: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
};

function mimeByExtension(path: string): string | null {
  const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const dot = path.lastIndexOf(".");
  if (dot === -1 || dot <= slash) return null;
  return MIME_BY_EXTENSION[path.slice(dot + 1).toLowerCase()] ?? null;
}

/** Best-effort MIME from a file extension; callers can override with an explicit type. */
export function guessMime(filePath: string): string {
  return mimeByExtension(filePath) ?? "application/octet-stream";
}

/** MIME for a media *URL*, or null when the extension gives no answer (query strings, CDN paths). */
export function guessMimeFromUrl(url: string): string | null {
  const q = url.search(/[?#]/);
  const clean = q === -1 ? url : url.slice(0, q);
  // Skip scheme + authority (`https://host:port`) so a TLD like `https://site.mov` never matches (#224).
  const scheme = clean.indexOf("://");
  if (scheme !== -1) {
    const pathStart = clean.indexOf("/", scheme + 3);
    if (pathStart === -1) return null;
    return mimeByExtension(clean.slice(pathStart));
  }
  return mimeByExtension(clean);
}
