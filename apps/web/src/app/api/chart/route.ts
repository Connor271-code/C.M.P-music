import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

type ChartItem = {
  rank: number;
  title: string;
  artist: string;
};

type YmArtist = { name?: string };
type YmTrack = { title?: string; version?: string; artists?: YmArtist[] };
type YmChartEntry = { track?: YmTrack; chart?: { position?: number } };

function formatTrack(track: YmTrack | undefined, fallbackRank: number, pos?: number): ChartItem | null {
  const baseTitle = (track?.title ?? "").trim();
  if (!baseTitle) return null;
  const version = (track?.version ?? "").trim();
  const title = version ? `${baseTitle} (${version})` : baseTitle;
  const artist = (track?.artists ?? [])
    .map((a) => (a?.name ?? "").trim())
    .filter(Boolean)
    .join(", ");
  return {
    rank: typeof pos === "number" && pos > 0 ? pos : fallbackRank,
    title,
    artist: artist || "Неизвестный исполнитель",
  };
}

export async function GET() {
  const headers = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    Accept: "application/json",
    "Accept-Language": "ru-RU,ru;q=0.9",
  };

  try {
    const res = await fetch("https://yandex.net", {
      headers,
      next: { revalidate: 3600 },
    });
    if (res.ok) {
      const json = await res.json();
      const rawList: YmChartEntry[] = Array.isArray(json?.result?.chart?.tracks)
        ? json.result.chart.tracks
        : [];
      const items = rawList
        .slice(0, 50)
        .map((entry, idx) => formatTrack(entry?.track, idx + 1, entry?.chart?.position))
        .filter((x): x is ChartItem => x !== null);
      if (items.length > 0) {
        return NextResponse.json({ source: "yandex-music-api", items });
      }
    }
  } catch {
    // fallback на парсинг страницы чарта ниже
  }

  try {
    const pageRes = await fetch("https://music.yandex.ru/chart", {
      headers: { ...headers, Accept: "text/html" },
      next: { revalidate: 3600 },
    });
    if (pageRes.ok) {
      const html = await pageRes.text();
      const nextDataMatch = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
      if (nextDataMatch?.[1]) {
        const parsed = JSON.parse(nextDataMatch[1]);
        const found: ChartItem[] = [];
        const walk = (node: unknown) => {
          if (!node || found.length >= 50) return;
          if (Array.isArray(node)) {
            for (const el of node) walk(el);
            return;
          }
          if (typeof node === "object") {
            const obj = node as Record<string, unknown>;
            if (obj.track && typeof obj.track === "object") {
              const chartObj = obj.chart as { position?: number } | undefined;
              const item = formatTrack(obj.track as YmTrack, found.length + 1, chartObj?.position);
              if (item && !found.some((f) => f.title === item.title && f.artist === item.artist)) {
                found.push(item);
              }
            }
            for (const val of Object.values(obj)) walk(val);
          }
        };
        walk(parsed);
        if (found.length > 0) {
          const normalized = found.slice(0, 50).map((it, i) => ({ ...it, rank: i + 1 }));
          return NextResponse.json({ source: "yandex-music-page", items: normalized });
        }
      }
    }
  } catch {
    // отдаём пустой список, клиент оставит резервный
  }

  return NextResponse.json({ source: "unavailable", items: [] });
}