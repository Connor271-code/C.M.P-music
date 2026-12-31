import { NextResponse } from "next/server";
import { isAllowedSoundCloudUrl } from "@/lib/soundcloud";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

const SEGMENT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const target = searchParams.get("u") ?? "";
  if (!target || !isAllowedSoundCloudUrl(target)) {
    return NextResponse.json({ error: "bad_url" }, { status: 400 });
  }

  const headers: Record<string, string> = { "User-Agent": SEGMENT_UA, Accept: "*/*" };
  const range = req.headers.get("range");
  if (range) headers.Range = range;

  try {
    const upstream = await fetch(target, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });

    if (!upstream.ok && upstream.status !== 206) {
      await upstream.body?.cancel().catch(() => {});
      return NextResponse.json(
        { error: "upstream_unavailable", status: upstream.status },
        { status: 502 },
      );
    }

    const outHeaders = new Headers();
    outHeaders.set("Content-Type", upstream.headers.get("content-type") || "application/octet-stream");
    outHeaders.set("Accept-Ranges", "bytes");
    outHeaders.set("Cache-Control", "private, max-age=600");
    outHeaders.set("Access-Control-Allow-Origin", "*");
    for (const name of ["content-length", "content-range", "etag", "last-modified"]) {
      const value = upstream.headers.get(name);
      if (value) outHeaders.set(name, value);
    }

    return new Response(req.method === "HEAD" ? null : upstream.body, {
      status: upstream.status,
      headers: outHeaders,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error: "segment_failed",
        reason: err instanceof Error ? err.message.slice(0, 160) : "unknown",
      },
      { status: 502 },
    );
  }
}

export async function HEAD(req: Request) {
  return GET(req);
}
