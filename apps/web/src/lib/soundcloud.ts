/**
 * Серверная обвязка SoundCloud: получение client_id, поиск треков и
 * резолв HLS-потока. Используется API-роутами /api/sc/*.
 * Только для Node.js runtime (использует обычный fetch и таймауты).
 */

const SC_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const CLIENT_ID_TTL_MS = 6 * 60 * 60_000;

let clientIdCache: { id: string; expiresAt: number } | null = null;
let clientIdPromise: Promise<string> | null = null;

async function fetchClientId(): Promise<string> {
  const res = await fetch("https://soundcloud.com/", {
    headers: {
      "User-Agent": SC_UA,
      "Accept-Language": "en-US,en;q=0.9",
      Accept: "text/html,application/xhtml+xml",
    },
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`sc_home_${res.status}`);
  const html = await res.text();

  const inline = html.match(/client_id\s*[:=]\s*"([A-Za-z0-9]{24,})"/);
  if (inline) return inline[1];

  const assets = Array.from(
    new Set(html.match(/https:\/\/a-v2\.sndcdn\.com\/assets\/[^"'\s]+\.js/g) ?? []),
  ).slice(0, 30);

  const found = await Promise.all(
    assets.map(async (asset) => {
      try {
        const jsRes = await fetch(asset, {
          signal: AbortSignal.timeout(8_000),
          cache: "no-store",
        });
        if (!jsRes.ok) return "";
        const js = await jsRes.text();
        return js.match(/client_id\s*[:=]\s*"([A-Za-z0-9]{24,})"/)?.[1] ?? "";
      } catch {
        return "";
      }
    }),
  );
  const id = found.find(Boolean);
  if (!id) throw new Error("sc_client_id_not_found");
  return id;
}

export async function getSoundCloudClientId(): Promise<string> {
  if (clientIdCache && clientIdCache.expiresAt > Date.now()) return clientIdCache.id;
  if (!clientIdPromise) {
    clientIdPromise = fetchClientId()
      .then((id) => {
        clientIdCache = { id, expiresAt: Date.now() + CLIENT_ID_TTL_MS };
        return id;
      })
      .finally(() => {
        clientIdPromise = null;
      });
  }
  return clientIdPromise;
}

export interface ScUser {
  username?: string;
  full_name?: string;
  verified?: boolean;
}

export interface ScTrack {
  id?: number;
  title?: string;
  user?: ScUser;
  publisher_metadata?: { artist?: string; album_title?: string };
  duration?: number;
  full_duration?: number;
  streamable?: boolean;
  access?: string;
  permalink_url?: string;
  playback_count?: number;
  genre?: string;
  artwork_url?: string;
  track_authorization?: string;
  media?: {
    transcodings?: Array<{
      url?: string;
      format?: { protocol?: string; mime_type?: string };
      quality?: string;
      snipped?: boolean;
    }>;
  };
}

export class SoundCloudError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

export async function searchSoundCloudTracks(query: string, limit = 20): Promise<ScTrack[]> {
  const clientId = await getSoundCloudClientId();
  const url =
    `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(query)}` +
    `&client_id=${encodeURIComponent(clientId)}&limit=${limit}&linked_partitioning=0&app_locale=en`;
  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new SoundCloudError(`sc_search_${res.status}`, res.status === 404 ? 404 : 502);
  const data = (await res.json()) as { collection?: ScTrack[] };
  return Array.isArray(data.collection) ? data.collection : [];
}

const trackCache = new Map<number, { track: ScTrack; expiresAt: number }>();
const TRACK_TTL_MS = 5 * 60_000;

/** Детали трека (включая список транскодингов) с коротким кэшем */
export async function getSoundCloudTrack(trackId: number, force = false): Promise<ScTrack> {
  const hit = trackCache.get(trackId);
  if (!force && hit && hit.expiresAt > Date.now()) return hit.track;
  const clientId = await getSoundCloudClientId();
  const trackRes = await fetch(
    `https://api-v2.soundcloud.com/tracks/${trackId}?client_id=${encodeURIComponent(clientId)}`,
    {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!trackRes.ok) {
    throw new SoundCloudError(`sc_track_${trackRes.status}`, trackRes.status === 404 ? 404 : 502);
  }
  const track = (await trackRes.json()) as ScTrack;
  trackCache.set(trackId, { track, expiresAt: Date.now() + TRACK_TTL_MS });
  if (trackCache.size > 500) {
    const now = Date.now();
    for (const [key, value] of trackCache) {
      if (value.expiresAt <= now) trackCache.delete(key);
    }
  }
  return track;
}

type ScTranscoding = NonNullable<NonNullable<ScTrack["media"]>["transcodings"]>[number];

/**
 * Обычный (незашифрованный) HLS-транскодинг. У треков с защитой SoundCloud
 * бывают только cbc-encrypted-hls / ctr-encrypted-hls — их воспроизвести нельзя.
 */
export function pickHlsTranscoding(track: ScTrack): ScTranscoding | null {
  const hls = (track.media?.transcodings ?? []).filter((t) => t.format?.protocol === "hls");
  const pick = (list: ScTranscoding[]) =>
    list.find((t) => (t.format?.mime_type ?? "").startsWith("audio/mp4")) ?? list[0] ?? null;
  // Сниппеты (snipped: true) — это 30-секундные превью; полный трек предпочтительнее.
  const full = hls.filter((t) => t.snipped !== true);
  return pick(full.length > 0 ? full : hls);
}

export function isPlayableSoundCloudTrack(track: ScTrack): boolean {
  if (track.streamable === false) return false;
  // Треки, у которых есть только snipped-транскодинги — это 30-секундные
  // превью (SoundCloud Go+ / ограничения правообладателя). Их пропускаем,
  // чтобы резолвер взял другой загруженный трек или ушёл на фолбэк.
  const hls = (track.media?.transcodings ?? []).filter(
    (t) => t.format?.protocol === "hls" && Boolean(t.url),
  );
  return hls.some((t) => t.snipped !== true);
}

export interface ScPlaylistResult {
  m3u8: string;
  playlistUrl: string;
}

/**
 * Возвращает m3u8-плейлист трека и URL, относительно которого в нём
 * разрешаются относительные ссылки на сегменты.
 */
export async function fetchSoundCloudPlaylist(trackId: number): Promise<ScPlaylistResult> {
  const clientId = await getSoundCloudClientId();
  let track = await getSoundCloudTrack(trackId);
  let chosen = pickHlsTranscoding(track);
  if (!chosen?.url) {
    // возможно, трек только что залили или сменились транскодинги — пробуем ещё раз
    track = await getSoundCloudTrack(trackId, true);
    chosen = pickHlsTranscoding(track);
  }
  if (track.streamable === false) throw new SoundCloudError("sc_not_streamable", 404);
  if (!chosen?.url) throw new SoundCloudError("sc_no_hls_transcoding", 404);

  const auth = track.track_authorization
    ? `&track_authorization=${encodeURIComponent(track.track_authorization)}`
    : "";
  const transcodingUrl = `${chosen.url}?client_id=${encodeURIComponent(clientId)}${auth}`;
  const transRes = await fetch(transcodingUrl, {
    headers: { Accept: "application/json", "User-Agent": SC_UA },
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!transRes.ok) throw new SoundCloudError(`sc_transcoding_${transRes.status}`, 502);
  const transText = await transRes.text();

  if (transText.trimStart().startsWith("#EXTM3U")) {
    return { m3u8: transText, playlistUrl: transcodingUrl };
  }

  let signedUrl = "";
  try {
    signedUrl = (JSON.parse(transText) as { url?: string }).url ?? "";
  } catch {
    signedUrl = "";
  }
  if (!signedUrl) throw new SoundCloudError("sc_no_signed_url", 502);

  const playlistRes = await fetch(signedUrl, {
    headers: { "User-Agent": SC_UA },
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!playlistRes.ok) throw new SoundCloudError(`sc_m3u8_${playlistRes.status}`, 502);
  return { m3u8: await playlistRes.text(), playlistUrl: signedUrl };
}

const ALLOWED_SEGMENT_HOSTS = [/(^|\.)soundcloud\.cloud$/i, /(^|\.)sndcdn\.com$/i];

export function isAllowedSoundCloudUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return false;
    return ALLOWED_SEGMENT_HOSTS.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
}

/**
 * Переписывает все ссылки в m3u8 на наш прокси /api/sc/seg?u=...
 */
export function rewriteSoundCloudPlaylist(
  m3u8: string,
  playlistUrl: string,
  proxyBase: string,
): string {
  const wrap = (uri: string): string => {
    let abs = uri;
    try {
      abs = new URL(uri, playlistUrl).toString();
    } catch {
      // оставляем как есть — прокси вернёт 400
    }
    return `${proxyBase}?u=${encodeURIComponent(abs)}`;
  };

  return m3u8
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return "";
      if (trimmed.startsWith("#")) {
        return trimmed.replace(/URI="([^"]+)"/g, (_m, uri: string) => `URI="${wrap(uri)}"`);
      }
      return wrap(trimmed);
    })
    .join("\n");
}
