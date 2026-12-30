import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const AUDIO_ITAGS = [140, 251, 250, 249, 139, 141];

async function probeClient(videoId: string, client?: string) {
  const started = Date.now();
  try {
    const { Innertube } = await import("youtubei.js");
    const yt = await Innertube.create({ retrieve_player: true });
    let info;
    try {
      info = client ? await yt.getInfo(videoId, { client: client as never }) : await yt.getInfo(videoId);
    } catch (err) {
      return { client: client ?? "default", error: String(err), ms: Date.now() - started };
    }
    const playability = info.playability_status?.status;
    const reason = info.playability_status?.reason;
    const formats = info.streaming_data?.adaptive_formats ?? [];
    const audio = AUDIO_ITAGS.map((itag) => formats.find((f) => f.itag === itag)).filter(Boolean) as typeof formats;
    if (audio.length === 0) {
      return {
        client: client ?? "default",
        playability,
        reason,
        formats: formats.length,
        audioItags: formats.filter((f) => String(f.mime_type).startsWith("audio")).map((f) => f.itag),
        ms: Date.now() - started,
      };
    }
    const fmt = audio[0];
    const url = await fmt.decipher(yt.session.player);
    const out: Record<string, unknown> = {
      client: client ?? "default",
      playability,
      reason,
      itag: fmt.itag,
      mime: fmt.mime_type,
      bitrate: fmt.bitrate,
      urlHost: url ? new URL(url).host : null,
      ms: Date.now() - started,
    };
    if (url) {
      try {
        const r = await fetch(url, {
          headers: { Range: "bytes=0-2047", Origin: "https://www.youtube.com" },
          cache: "no-store",
        });
        const buf = new Uint8Array(await r.arrayBuffer());
        out.stream = {
          status: r.status,
          contentType: r.headers.get("content-type"),
          contentLength: r.headers.get("content-length"),
          contentRange: r.headers.get("content-range"),
          bytes: buf.length,
          headHex: Array.from(buf.slice(0, 8))
            .map((b) => b.toString(16).padStart(2, "0"))
            .join(""),
        };
      } catch (err) {
        out.streamError = String(err);
      }
    }
    return out;
  } catch (err) {
    return { client: client ?? "default", error: String(err), ms: Date.now() - started };
  }
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const videoId = searchParams.get("v") || "x1ZtIVuHph0";
  const clients = (searchParams.get("clients") || "IOS,ANDROID_VR,TV_SIMPLY,TV_EMBEDDED,ANDROID,YTMUSIC_ANDROID")
    .split(",")
    .map((c) => c.trim())
    .filter(Boolean);
  const results = [];
  for (const c of clients) {
    results.push(await probeClient(videoId, c));
  }
  return NextResponse.json({ videoId, results });
}
