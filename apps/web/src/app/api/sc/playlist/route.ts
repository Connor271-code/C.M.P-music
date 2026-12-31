import { NextResponse } from "next/server";
import {
  fetchSoundCloudPlaylist,
  rewriteSoundCloudPlaylist,
  SoundCloudError,
} from "@/lib/soundcloud";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

// Короткий кэш готового плейлиста (подписанные ссылки на сегменты живут дольше)
const playlistCache = new Map<number, { body: string; expiresAt: number }>();
const CACHE_TTL_MS = 4 * 60_000;

async function handle(req: Request, headOnly: boolean): Promise<Response> {
  const { searchParams, origin } = new URL(req.url);
  const rawId = searchParams.get("id") ?? "";
  const trackId = Number(rawId);
  if (!/^\d{1,15}$/.test(rawId) || !Number.isSafeInteger(trackId) || trackId <= 0) {
    return NextResponse.json({ error: "bad_id" }, { status: 400 });
  }

  try {
    let entry = playlistCache.get(trackId);
    if (!entry || entry.expiresAt <= Date.now()) {
      const { m3u8, playlistUrl } = await fetchSoundCloudPlaylist(trackId);
      const body = rewriteSoundCloudPlaylist(m3u8, playlistUrl, `${origin}/api/sc/seg`);
      entry = { body, expiresAt: Date.now() + CACHE_TTL_MS };
      playlistCache.set(trackId, entry);
      if (playlistCache.size > 200) {
        // простая очистка самых старых записей
        const now = Date.now();
        for (const [key, value] of playlistCache) {
          if (value.expiresAt <= now) playlistCache.delete(key);
        }
      }
    }

    const headers = new Headers({
      "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
    });
    return new Response(headOnly ? null : entry.body, { status: 200, headers });
  } catch (err) {
    const status = err instanceof SoundCloudError ? err.status : 502;
    return NextResponse.json(
      { error: "playlist_failed", reason: err instanceof Error ? err.message.slice(0, 200) : "unknown" },
      { status },
    );
  }
}

export async function GET(req: Request) {
  return handle(req, false);
}

export async function HEAD(req: Request) {
  return handle(req, true);
}
