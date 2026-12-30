import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const videoId = searchParams.get("v") || "x1ZtIVuHph0";
  const clientsParam =
    searchParams.get("clients") ||
    "ANDROID_VR,IOS,ANDROID,TV_SIMPLY,TV_EMBEDDED,WEB_EMBEDDED,MWEB,WEB,YTMUSIC,YTMUSIC_ANDROID,VISIONOS";
  const clients = clientsParam.split(",");
  const out: Record<string, unknown>[] = [];
  try {
    const { Innertube } = await import("youtubei.js");
    const yt = await Innertube.create({ retrieve_player: true });
    out.push({ client: "session", visitor: Boolean(yt.session.context.client.visitorData), player: Boolean(yt.session.player) });
    for (const client of clients) {
      const started = Date.now();
      try {
        const info = await yt.getInfo(videoId, { client: client as never });
        const status = info.playability_status?.status;
        const reason = info.playability_status?.reason;
        const formats = info.streaming_data?.adaptive_formats ?? [];
        const fmt = formats.find((f) => f.itag === 140) ?? formats.find((f) => String(f.mime_type).startsWith("audio"));
        let urlInfo: Record<string, unknown> = {};
        if (fmt && status === "OK") {
          let url = "";
          try {
            url = await fmt.decipher(yt.session.player);
          } catch (e) {
            urlInfo.decipherError = String(e);
          }
          if (!url && fmt.url) url = fmt.url;
          if (url) {
            urlInfo.hasUrl = true;
            const r = await fetch(url, {
              headers: {
                "User-Agent": "com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12; GB) gzip",
                Range: "bytes=0-2047",
                Origin: "https://www.youtube.com",
              },
              cache: "no-store",
            });
            urlInfo.streamStatus = r.status;
            urlInfo.streamLen = r.headers.get("content-length");
            urlInfo.streamCr = r.headers.get("content-range");
            await r.arrayBuffer().catch(() => {});
          }
        }
        out.push({
          client,
          status,
          reason,
          formats: formats.length,
          itag: fmt?.itag ?? null,
          mime: fmt?.mime_type ?? null,
          ms: Date.now() - started,
          ...urlInfo,
        });
      } catch (err) {
        out.push({ client, error: String(err).slice(0, 200), ms: Date.now() - started });
      }
    }
  } catch (err) {
    out.push({ error: String(err) });
  }
  return NextResponse.json({ videoId, out });
}
