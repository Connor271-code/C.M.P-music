import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const q = (searchParams.get("q") ?? "").trim();
  if (!q) {
    return NextResponse.json({ videoId: null });
  }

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
    if (!res.ok) {
      return NextResponse.json({ videoId: null });
    }
    const html = await res.text();
    const match = html.match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
    return NextResponse.json({ videoId: match ? match[1] : null });
  } catch {
    return NextResponse.json({ videoId: null });
  }
}