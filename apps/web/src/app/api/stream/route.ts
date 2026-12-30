import { NextResponse } from "next/server";
import type { Innertube } from "youtubei.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * Audio relay: resolves a YouTube video to its audio-only stream on the server
 * (Vercel has direct access to YouTube) and proxies the bytes to the client.
 * This is what makes playback work from networks where YouTube is blocked.
 */

const AUDIO_ITAGS = [140, 251, 250, 249, 139];
const CLIENT_UA =
  "com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12; GB) gzip";
const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

interface ResolvedAudio {
  url: string;
  mime: string;
  expiresAt: number;
}

const audioCache = new Map<string, ResolvedAudio>();
let sessionPromise: Promise<Innertube> | null = null;

async function getSession(): Promise<Innertube> {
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

  let session = await getSession();
  let info;
  try {
    info = await session.getInfo(videoId, { client: "ANDROID_VR" });
  } catch {
    // сессия могла устареть — пересоздаём один раз
    sessionPromise = null;
    session = await getSession();
    info = await session.getInfo(videoId, { client: "ANDROID_VR" });
  }

  const formats = info.streaming_data?.adaptive_formats ?? [];
  for (const itag of AUDIO_ITAGS) {
    const fmt = formats.find((f) => f.itag === itag);
    if (!fmt) continue;
    let url = "";
    try {
      url = await fmt.decipher(session.session.player);
    } catch {
      url = "";
    }
    if (!url && fmt.url) url = fmt.url;
    if (!url) continue;
    const mime = (fmt.mime_type ?? "audio/mp4").split(";")[0].trim() || "audio/mp4";
    const resolved: ResolvedAudio = { url, mime, expiresAt: expiryFromUrl(url) };
    audioCache.set(videoId, resolved);
    return resolved;
  }

  throw new Error("no_audio_format");
}

async function upstreamFetch(resolved: ResolvedAudio, range: string | undefined, method: string) {
  const headers: Record<string, string> = {
    "User-Agent": CLIENT_UA,
    Origin: "https://www.youtube.com",
    Referer: "https://www.youtube.com/",
  };
  if (range) headers.Range = range;
  return fetch(resolved.url, {
    method: method === "HEAD" ? "HEAD" : "GET",
    headers,
    cache: "no-store",
  });
}

async function handle(req: Request, headOnly: boolean): Promise<Response> {
  const { searchParams } = new URL(req.url);
  const videoId = (searchParams.get("id") ?? "").trim();
  if (!VIDEO_ID_RE.test(videoId)) {
    return NextResponse.json({ error: "bad_id" }, { status: 400 });
  }

  const range = req.headers.get("range") ?? undefined;

  try {
    let resolved = await resolveAudio(videoId);
    let upstream = await upstreamFetch(resolved, range, headOnly ? "HEAD" : "GET");

    if (upstream.status === 403 || upstream.status === 404 || upstream.status === 410) {
      audioCache.delete(videoId);
      resolved = await resolveAudio(videoId, true);
      upstream = await upstreamFetch(resolved, range, headOnly ? "HEAD" : "GET");
    }

    if (!upstream.ok && upstream.status !== 206) {
      return NextResponse.json(
        { error: "upstream_unavailable", status: upstream.status },
        { status: 502 },
      );
    }

    const headers = new Headers();
    headers.set("Content-Type", upstream.headers.get("content-type") || resolved.mime);
    headers.set("Accept-Ranges", "bytes");
    const contentLength = upstream.headers.get("content-length");
    if (contentLength) headers.set("Content-Length", contentLength);
    const contentRange = upstream.headers.get("content-range");
    if (contentRange) headers.set("Content-Range", contentRange);
    headers.set("Cache-Control", "no-store");

    if (headOnly || !upstream.body) {
      return new Response(null, { status: upstream.status, headers });
    }
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch {
    return NextResponse.json({ error: "resolve_failed" }, { status: 502 });
  }
}

export async function GET(req: Request) {
  return handle(req, false);
}

export async function HEAD(req: Request) {
  return handle(req, true);
}
