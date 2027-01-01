import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

type ChartItem = {
  rank: number;
  title: string;
  artist: string;
  coverUrl?: string;
  durationMs?: number;
  embedUrl?: string;
};

type YmArtist = { name?: string };
type YmAlbum = {
  id?: string | number; coverUri?: string; ogImage?: string };
type YmTrack = {
  id?: string | number;
  title?: string;
  version?: string;
  durationMs?: number;
  embedUrl?: string;
  coverUri?: string;
  ogImage?: string;
  artists?: YmArtist[];
  albums?: YmAlbum[];
};
type YmChartEntry = { track?: YmTrack; chart?: { position?: number } };

function resolveCover(raw?: string): string | undefined {
  const value = (raw ?? "").trim();
  if (!value) return undefined;
  const withProto = value.startsWith("http")
    ? value
    : `https://${value.replace(/^\/+/, "")}`;
  return withProto.replace("%%", "200x200");
}

function formatTrack(
  track: YmTrack | undefined,
  fallbackRank: number,
  pos?: number,
): ChartItem | null {
  const baseTitle = (track?.title ?? "").trim();
  if (!baseTitle) return null;
  const version = (track?.version ?? "").trim();
  const title = version ? `${baseTitle} (${version})` : baseTitle;
  const artist = (track?.artists ?? [])
    .map((a) => (a?.name ?? "").trim())
    .filter(Boolean)
    .join(", ");
  const rawCover =
    track?.coverUri ??
    track?.ogImage ??
    track?.albums?.[0]?.coverUri ??
    track?.albums?.[0]?.ogImage;

  const trackId = track?.id;
  const albumId = track?.albums?.[0]?.id;
  const embedBase = "https://" + "music.yandex.ru" + "/iframe/#track/";
  const embedUrl =
    trackId && albumId ? `${embedBase}${trackId}/${albumId}` : undefined;

  return {
    rank: typeof pos === "number" && pos > 0 ? pos : fallbackRank,
    title,
    artist: artist || "Неизвестный исполнитель",
    coverUrl: resolveCover(rawCover),
    embedUrl,
    durationMs:
      typeof track?.durationMs === "number" && track.durationMs > 0
        ? track.durationMs
        : undefined,
  };
}

export async function GET() {
  const headers = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    Accept: "application/json",
    "Accept-Language": "ru-RU,ru;q=0.9",
  };

  const endpoints = [
    {
      source: "yandex-music-api",
      url: "https://api.music.yandex.net/landing3/chart",
      extraHeaders: { "X-Yandex-Music-Client": "YandexMusicAndroid/24023621" },
      pick: (json: unknown): YmChartEntry[] => {
        const j = json as { result?: { chart?: { tracks?: YmChartEntry[] } } };
        return Array.isArray(j?.result?.chart?.tracks) ? j.result.chart.tracks : [];
      },
    },
    {
      source: "yandex-music-handler",
      url: "https://music.yandex.ru/handlers/main.jsx?what=chart",
      extraHeaders: { Referer: "https://music.yandex.ru/chart" },
      pick: (json: unknown): YmChartEntry[] => {
        const j = json as { chartPositions?: YmChartEntry[] };
        return Array.isArray(j?.chartPositions) ? j.chartPositions : [];
      },
    },
  ];

  const debug: string[] = [];
  for (const ep of endpoints) {
    try {
      const reqHeaders = new Headers(headers);
      for (const [key, value] of Object.entries(ep.extraHeaders as Record<string, string | undefined>)) {
        if (typeof value === "string") {
          reqHeaders.set(key, value);
        }
      }
      const res = await fetch(ep.url, {
        headers: reqHeaders,
        cache: "no-store",
      });
      if (!res.ok) { debug.push(ep.source + ':http_' + res.status); continue; }
      const json = await res.json();
      const rawList = ep.pick(json);
      debug.push(ep.source + ':raw=' + rawList.length);
      const items = rawList
        .slice(0, 50)
        .map((entry, idx) =>
          formatTrack(entry?.track, idx + 1, entry?.chart?.position),
        )
        .filter((x): x is ChartItem => x !== null);
      if (items.length > 0) {
        return NextResponse.json({ source: ep.source, items });
      }
    } catch (err) {
      debug.push(ep.source + ':err=' + String(err));
      // пробуем следующий источник
    }
  }

  try {
  const { readFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const rawFile = await readFile(join(process.cwd(), "public", "chart-snapshot.json"), "utf8");
  if (rawFile) {
    const snapJson = JSON.parse(rawFile) as { result?: { chart?: { tracks?: YmChartEntry[] } } };
    const snapRaw = Array.isArray(snapJson?.result?.chart?.tracks) ? snapJson.result.chart.tracks : [];
    const snapItems = snapRaw
      .slice(0, 50)
      .map((entry, idx) => formatTrack(entry?.track, idx + 1, entry?.chart?.position))
      .filter((x): x is ChartItem => x !== null);
    if (snapItems.length > 0) {
      return NextResponse.json({ source: "yandex-music-snapshot", items: snapItems });
    }
  }
} catch (err) {
  debug.push("snapshot:err=" + String(err));
}
return NextResponse.json({ source: "unavailable", items: [], debug });
}
