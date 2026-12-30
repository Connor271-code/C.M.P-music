import { NextResponse } from "next/server";
import type { Innertube } from "youtubei.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * Аудиорелей: сервер (Vercel) достаёт аудиодорожку ролика YouTube и отдаёт её
 * клиенту через себя. Благодаря этому музыка играет там, где YouTube
 * заблокирован (например, в РФ без VPN): клиент общается только с нашим доменом.
 */

const AUDIO_ITAGS = [140, 251, 250, 249, 139];
const CLIENTS = ["ANDROID_VR", "IOS", "ANDROID", "MWEB", "WEB_EMBEDDED"] as const;
const CLIENT_UA =
  "com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12; GB) gzip";
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
// googlevideo отдаёт данные только на ограниченные диапазоны, поэтому режем на куски
const MAX_CHUNK = 4 * 1024 * 1024;

interface ResolvedAudio {
  url: string;
  mime: string;
  expiresAt: number;
}

const audioCache = new Map<string, ResolvedAudio>();
let sessionPromise: Promise<Innertube> | null = null;

async function getSession(fresh = false): Promise<Innertube> {
  if (fresh) sessionPromise = null;
  if (!sessionPromise) {
    sessionPromise = (async () => {
      const { Innertube } = await import("youtubei.js");
      return Innertube.create({ retrieve_player: true });
    })().catch((err) => {
      sessionPromise = null;
      throw err;
    });
  }
  return sessionPromise;
}

function expiryFromUrl(url: string): number {
  try {
    const expire = Number(new URL(url).searchParams.get("expire") ?? "0");
    if (expire > 0) {
      return Math.max(Date.now() + 60_000, expire * 1000 - 120_000);
    }
  } catch {
    // игнорируем и используем значение по умолчанию
  }
  return Date.now() + 30 * 60_000;
}

async function resolveAudio(videoId: string, force = false): Promise<ResolvedAudio> {
  const hit = audioCache.get(videoId);
  if (!force && hit && hit.expiresAt > Date.now()) return hit;

  const failures: string[] = [];
  for (let round = 0; round < 2; round++) {
    let yt: Innertube;
    try {
      yt = await getSession(round > 0);
    } catch (err) {
      failures.push(`session:${String(err).slice(0, 80)}`);
      continue;
    }

    for (const client of CLIENTS) {
      try {
        const info = await yt.getInfo(videoId, { client: client as never });
        if (info.playability_status?.status !== "OK") {
          failures.push(`${client}:${info.playability_status?.status ?? "unknown"}`);
          continue;
        }
        const formats = info.streaming_data?.adaptive_formats ?? [];
        let found = false;
        for (const itag of AUDIO_ITAGS) {
          const fmt = formats.find((f) => f.itag === itag);
          if (!fmt) continue;
          let url = "";
          try {
            url = await fmt.decipher(yt.session.player);
          } catch {
            url = "";
          }
          if (!url && fmt.url) url = fmt.url;
          if (!url) continue;
          found = true;
          const mime = (fmt.mime_type ?? "audio/mp4").split(";")[0].trim() || "audio/mp4";
          const resolved: ResolvedAudio = { url, mime, expiresAt: expiryFromUrl(url) };
          audioCache.set(videoId, resolved);
          return resolved;
        }
        failures.push(`${client}:${found ? "no_url" : "no_audio_format"}`);
      } catch (err) {
        failures.push(`${client}:${String(err).replace(/\s+/g, " ").slice(0, 120)}`);
      }
    }
  }

  throw new Error(failures.slice(0, 12).join(" | "));
}

/** Всегда превращаем запрос клиента в ограниченный диапазон для googlevideo. */
function boundedRange(range: string | undefined): string {
  if (!range) return `bytes=0-${MAX_CHUNK - 1}`;
  const m = range.match(/^bytes=(\d+)-(\d*)$/);
  if (!m) return range; // суффиксный диапазон bytes=-N уже ограничен
  const start = Number(m[1]);
  const requestedEnd = m[2] ? Number(m[2]) : start + MAX_CHUNK - 1;
  const end = Math.min(requestedEnd, start + MAX_CHUNK - 1);
  return `bytes=${start}-${end}`;
}

async function upstreamFetch(resolved: ResolvedAudio, range: string): Promise<Response> {
  return fetch(resolved.url, {
    headers: {
      "User-Agent": CLIENT_UA,
      Origin: "https://www.youtube.com",
      Referer: "https://www.youtube.com/",
      Range: range,
    },
    cache: "no-store",
  });
}

function buildHeaders(upstream: Response, fallbackMime: string): Headers {
  const headers = new Headers();
  headers.set("Content-Type", upstream.headers.get("content-type") || fallbackMime);
  headers.set("Accept-Ranges", "bytes");
  const contentLength = upstream.headers.get("content-length");
  if (contentLength) headers.set("Content-Length", contentLength);
  const contentRange = upstream.headers.get("content-range");
  if (contentRange) headers.set("Content-Range", contentRange);
  headers.set("Cache-Control", "no-store");
  return headers;
}

async function handle(req: Request, headOnly: boolean): Promise<Response> {
  const { searchParams } = new URL(req.url);
  const videoId = (searchParams.get("id") ?? "").trim();
  if (!VIDEO_ID_RE.test(videoId)) {
    return NextResponse.json({ error: "bad_id" }, { status: 400 });
  }

  const range = boundedRange(req.headers.get("range") ?? undefined);

  try {
    let resolved = await resolveAudio(videoId);
    let upstream = await upstreamFetch(resolved, range);

    if (upstream.status === 403 || upstream.status === 404 || upstream.status === 410) {
      await upstream.body?.cancel().catch(() => {});
      audioCache.delete(videoId);
      resolved = await resolveAudio(videoId, true);
      upstream = await upstreamFetch(resolved, range);
    }

    if (!upstream.ok && upstream.status !== 206) {
      await upstream.body?.cancel().catch(() => {});
      return NextResponse.json(
        { error: "upstream_unavailable", status: upstream.status },
        { status: 502 },
      );
    }

    const headers = buildHeaders(upstream, resolved.mime);
    if (headOnly) {
      await upstream.body?.cancel().catch(() => {});
      return new Response(null, { status: upstream.status, headers });
    }
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: "resolve_failed", reason: reason.slice(0, 600) },
      { status: 502 },
    );
  }
}

export async function GET(req: Request) {
  return handle(req, false);
}

export async function HEAD(req: Request) {
  return handle(req, true);
}
