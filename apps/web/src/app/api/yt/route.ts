import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const q = (searchParams.get("q") ?? "").trim();
  if (!q) return NextResponse.json({ videoId: null });

  try {
    const host = "www." + "youtube.com";
    const url = "https://" + host + "/results?search_query=" + encodeURIComponent(q);
    const res = await fetch(url, {
      cache: "no-store",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8",
      },
    });
    if (!res.ok) return NextResponse.json({ videoId: null });
    const html = await res.text();
    const matches = [...html.matchAll(/"videoId":"([a-zA-Z0-9_-]{11})"/g)].map((m) => m[1]);
    const unique = [...new Set(matches)].slice(0, 5);

    for (const id of unique) {
      const checkUrl =
        "https://" +
        host +
        "/oembed?format=json&url=" +
        encodeURIComponent("https://" + host + "/watch?v=" + id);
      const check = await fetch(checkUrl, { cache: "no-store" });
      if (check.ok) return NextResponse.json({ videoId: id });
    }
    return NextResponse.json({ videoId: unique[0] ?? null });
  } catch {
    return NextResponse.json({ videoId: null });
  }
}