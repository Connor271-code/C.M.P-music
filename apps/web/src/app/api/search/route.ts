import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export interface CatalogTrack {
  id: string;
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  audioUrl: string;
  coverUrl: string;
}

interface ItunesSong {
  trackId?: number;
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  trackTimeMillis?: number;
  previewUrl?: string;
  artworkUrl100?: string;
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const q = (searchParams.get("q") ?? "").trim();
  if (q.length < 2) {
    return NextResponse.json({ tracks: [] });
  }

  try {
    const query = new URLSearchParams({
      term: q,
      media: "music",
      entity: "song",
      country: "RU",
      limit: "8",
    });
    const endpoint = ["https://itunes.apple.com", "search?" + query.toString()].join("/");
    const res = await fetch(endpoint, { cache: "no-store" });
    if (!res.ok) {
      return NextResponse.json({ tracks: [] });
    }
    const data = (await res.json()) as { results?: ItunesSong[] };
    const tracks: CatalogTrack[] = (data.results ?? [])
      .filter((item) => item.trackName && item.artistName && item.previewUrl)
      .map((item) => ({
        id: "cat-" + String(item.trackId ?? Math.random()),
        title: item.trackName!.trim(),
        artist: item.artistName!.trim(),
        album: (item.collectionName ?? "").trim(),
        durationMs: item.trackTimeMillis ?? 30_000,
        audioUrl: item.previewUrl!,
        coverUrl: (item.artworkUrl100 ?? "").replace("100x100bb", "600x600bb"),
      }));

    return NextResponse.json({ tracks });
  } catch {
    return NextResponse.json({ tracks: [] });
  }
}