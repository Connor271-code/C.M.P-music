import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const UA = "com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12; GB) gzip";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const videoId = searchParams.get("v") || "x1ZtIVuHph0";
  const out: Record<string, unknown> = {};
  try {
    const { Innertube } = await import("youtubei.js");
    const yt = await Innertube.create({ retrieve_player: true });
    const info = await yt.getInfo(videoId, { client: "ANDROID_VR" });
    const formats = info.streaming_data?.adaptive_formats ?? [];
    const fmt = formats.find((f) => f.itag === 140) ?? formats.find((f) => String(f.mime_type).startsWith("audio"));
    if (!fmt) return NextResponse.json({ error: "no_format", playability: info.playability_status });
    const url = await fmt.decipher(yt.session.player);
    const parsed = new URL(url);
    out.urlKeys = Array.from(parsed.searchParams.keys());
    out.rangeParam = parsed.searchParams.get("range");
    out.host = parsed.host;
    out.itag = fmt.itag;
    const ua = searchParams.get("ua") || UA;
    const tests: Array<{ name: string; headers: Record<string, string> }> = [
      { name: "no-range", headers: {} },
      { name: "0-1023", headers: { Range: "bytes=0-1023" } },
      { name: "0-", headers: { Range: "bytes=0-" } },
      { name: "0-999999", headers: { Range: "bytes=0-999999" } },
      { name: "0-1048575", headers: { Range: "bytes=0-1048575" } },
      { name: "1000-", headers: { Range: "bytes=1000-" } },
      { name: "1000-2000", headers: { Range: "bytes=1000-2000" } },
      { name: "tail", headers: { Range: "bytes=3575000-3575977" } },
    ];
    const results = [];
    for (const t of tests) {
      const started = Date.now();
      try {
        const r = await fetch(url, {
          headers: { "User-Agent": ua, Origin: "https://www.youtube.com", Referer: "https://www.youtube.com/", ...t.headers },
          method: t.name === "no-range" && searchParams.get("method") === "head" ? "HEAD" : "GET",
          cache: "no-store",
        });
        const ab = r.body ? await r.arrayBuffer() : new ArrayBuffer(0);
        const text = ab.byteLength < 400 ? new TextDecoder().decode(ab) : "";
        results.push({
          name: t.name,
          status: r.status,
          len: r.headers.get("content-length"),
          cr: r.headers.get("content-range"),
          got: ab.byteLength,
          ms: Date.now() - started,
          body: r.status >= 400 ? text.slice(0, 300) : undefined,
        });
      } catch (err) {
        results.push({ name: t.name, error: String(err), ms: Date.now() - started });
      }
    }
    out.tests = results;
  } catch (err) {
    out.error = String(err);
  }
  return NextResponse.json(out);
}
