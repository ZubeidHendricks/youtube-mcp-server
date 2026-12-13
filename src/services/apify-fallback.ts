/**
 * Optional fallback for transcripts: when YouTube refuses the request (common from cloud and
 * datacenter IPs, see #19), retry it once through a hosted transcript Actor on Apify, billed to
 * APIFY_TOKEN. Without the token nothing changes.
 */

export interface TranscriptLine {
  text: string;
  offset: number;
  duration: number;
  lang?: string;
}

const APIFY_RUN_URL =
  'https://api.apify.com/v2/acts/stonebridgeapi~youtube-transcript-api/run-sync-get-dataset-items?timeout=120&clean=true';

/** The Actor reached the video, but it has no transcript in the requested language. */
export class TranscriptUnavailableError extends Error {}

export function apifyToken(): string | undefined {
  const token = process.env.APIFY_TOKEN?.trim();
  return token ? token : undefined;
}

/** Fetches a transcript through the Apify Actor. Offsets and durations are in ms, like youtube-transcript. */
export async function fetchTranscriptViaApify(
  videoId: string,
  language: string | undefined,
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<TranscriptLine[]> {
  const res = await fetchImpl(APIFY_RUN_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      videos: [videoId],
      language,
      fallbackToDefault: !language,
      preferManualCaptions: true,
      outputFormat: 'segments',
      includeMetadata: false,
      includeChapters: false,
    }),
    signal: AbortSignal.timeout(150_000),
  });
  if (!res.ok) throw new Error(`Apify returned HTTP ${res.status}`);
  const items: unknown = await res.json();
  const item = Array.isArray(items) ? items.find((i) => i && typeof i === 'object') : undefined;
  if (!item) throw new Error('Apify returned no result');

  const segments: Array<{ start: number; end: number; text: string }> = Array.isArray(item.segments) ? item.segments : [];
  if (item.status === 'ok' && segments.length) {
    return segments.map((s) => ({
      text: String(s.text ?? ''),
      offset: Math.round(s.start * 1000),
      duration: Math.round((s.end - s.start) * 1000),
      lang: item.language ?? language,
    }));
  }
  if (item.status === 'ok' || item.status === 'no_transcript') {
    throw new TranscriptUnavailableError(
      item.availableDefaultLanguage
        ? `No transcript in ${language} for this video (${videoId}). Its default transcript is in ${item.availableDefaultLanguage}.`
        : `This video has no captions, or it is private or unavailable (${videoId}).`,
    );
  }
  throw new Error(item.error ?? `Apify returned status ${item.status}`);
}

function isMissingLanguage(error: unknown): boolean {
  return error instanceof Error && error.message.includes('No transcripts are available in ');
}

/**
 * Runs the direct fetch. If it fails and APIFY_TOKEN is set, retries once through Apify.
 * A missing language isn't retried: YouTube answered, so a hosted fetch won't change it.
 * If the fallback fails for any other reason, the original error is thrown.
 */
export async function withApifyFallback(
  videoId: string,
  language: string | undefined,
  direct: () => Promise<TranscriptLine[]>,
  fetchImpl: typeof fetch = fetch,
): Promise<TranscriptLine[]> {
  try {
    return await direct();
  } catch (error) {
    const token = apifyToken();
    if (!token || isMissingLanguage(error)) throw error;
    try {
      return await fetchTranscriptViaApify(videoId, language, token, fetchImpl);
    } catch (fallbackError) {
      if (fallbackError instanceof TranscriptUnavailableError) throw fallbackError;
      throw error;
    }
  }
}
