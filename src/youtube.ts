const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

export function isYouTubeVideoId(value: unknown): value is string {
  return typeof value === "string" && VIDEO_ID.test(value);
}

/** Prefer the imported ID; accept only recognized YouTube URL shapes as fallback. */
export function getYouTubeVideoId(storedId: unknown, storedUrl?: unknown): string | null {
  if (isYouTubeVideoId(storedId)) return storedId;
  if (typeof storedUrl !== "string") return null;
  try {
    const url = new URL(storedUrl);
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    let candidate: string | null = null;
    if (host === "youtu.be") candidate = url.pathname.split("/").filter(Boolean)[0] ?? null;
    else if (["youtube.com", "m.youtube.com", "youtube-nocookie.com"].includes(host)) {
      candidate = url.searchParams.get("v");
      const parts = url.pathname.split("/").filter(Boolean);
      if (!candidate && ["embed", "shorts", "live"].includes(parts[0] ?? "")) candidate = parts[1] ?? null;
    }
    return isYouTubeVideoId(candidate) ? candidate : null;
  } catch { return null; }
}

export function youTubeEmbedErrorMessage(code: number): string {
  const messages: Record<number,string> = {
    2: "This YouTube video ID is invalid.",
    5: "This video cannot be played in the embedded player.",
    100: "This video is unavailable, private or removed.",
    101: "The video owner does not allow embedded playback.",
    150: "The video owner does not allow embedded playback.",
    153: "YouTube could not verify the embed request.",
  };
  return messages[code] || "YouTube could not play this video here. Your notes remain available.";
}
