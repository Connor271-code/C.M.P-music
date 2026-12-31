import { NextResponse } from "next/server";
import type { Innertube } from "youtubei.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;
export const preferredRegion = "fra1";

const INVIDIOUS = [
  "https://yt.chocolatemoo53.com",
  "https://invidious.nerdvpn.de",
  "https://invidious.tiekoetter.com",
  "https://inv.nadeko.net",
  "https://invidious.f5.si",
  "https://invidious.privacyredirect.com",
  "https://iv.melmac.space",
  "https://invidious.jing.rocks",
  "https://inv.tux.pizza",
  "https://invidious.reallyaweso.me",
  "https://yt.artemislena.eu",
  "https://invidious.einfachzocken.eu",
  "https://inv.us.projectsegfau.lt",
  "https://invidious.lunivers.trade",
  "https://invidious.materialio.us",
  "https://inv.zzls.xyz",
  "https://invidious.perennialte.ch",
  "https://yt.drgnz.club",
  "https://inv.tokhmi.xyz",
  "https://vid.puffyan.us",
];

const PIPED = [
  "https://pipedapi.kavin.rocks",
  "https://pipedapi.adminforge.de",
  "https://api.piped.private.coffee",
  "https://pipedapi.drgns.space",
  "https://pipedapi.reallyaweso.me",
  "https://pipedapi.leptons.xyz",
  "https://piped-api.lunar.icu",
  "https://pipedapi.darkness.services",
  "https://pipedapi.ducks.party",
  "https://pipedapi.nosebs.ru",
  "https://pipedapi.orangenet.cc",
  "https://pipedapi.vyper.me",
  "https://piped-api.privacy.com.de",
  "https://pipedapi.astartes.life",
];

const COBALT = [
  "https://cobalt-api.kwiatekmiki.com",
  "https://cobalt-api.ayo.tf",
  "https://cobalt-backend.canine.tools",
  "https://api.cobalt.best",
  "https://cobalt.255x.ru",
  "https://co.eepy.today",
  "https://api.cobalt.tools",
];

async function checkAudioUrl(url: string): Promise<string> {
  try {
    const res = await fetch(url, {
      headers: { Range: "bytes=0-1023" },
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    await res.body?.cancel().catch(() => {});
    return `${res.status}:${(res.headers.get("content-type") ?? "").split(";")[0]}`;
  } catch (err) {
    return `err:${String(err instanceof Error ? err.message : err).slice(0, 40)}`;
  }
}

async function probeInvidious(base: string, videoId: string) {
  const t0 = Date.now();
  try {
    const res = await fetch(`${base}/api/v1/videos/${videoId}`, {
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return { base, ok: false, status: res.status, ms: Date.now() - t0 };
    }
    const data = (await res.json()) as {
      adaptiveFormats?: Array<{ itag?: string | number; type?: string; url?: string; bitrate?: string }>;
      formatStreams?: Array<{ itag?: string; type?: string; url?: string }>;
    };
    const audio = (data.adaptiveFormats ?? []).filter(
      (f) => (f.type ?? "").startsWith("audio/") && f.url,
    );
    const pick =
      audio.find((f) => String(f.itag) === "140") ??
      audio.find((f) => (f.type ?? "").includes("mp4")) ??
      audio[0];
    if (!pick?.url) {
      return {
        base,
        ok: false,
        status: res.status,
        ms: Date.now() - t0,
        note: `no_audio adaptive=${data.adaptiveFormats?.length ?? 0}`,
      };
    }
    const host = (() => {
      try {
        return new URL(pick.url).host;
      } catch {
        return "badurl";
      }
    })();
    const range = await checkAudioUrl(pick.url);
    return {
      base,
      ok: true,
      status: res.status,
      ms: Date.now() - t0,
      itag: pick.itag,
      type: (pick.type ?? "").slice(0, 30),
      host,
      range,
      urlStart: pick.url.slice(0, 60),
    };
  } catch (err) {
    return {
      base,
      ok: false,
      ms: Date.now() - t0,
      error: String(err instanceof Error ? err.message : err).slice(0, 80),
    };
  }
}

async function probePiped(base: string, videoId: string) {
  const t0 = Date.now();
  try {
    const res = await fetch(`${base}/streams/${videoId}`, {
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return { base, ok: false, status: res.status, ms: Date.now() - t0 };
    }
    const data = (await res.json()) as {
      audioStreams?: Array<{ itag?: number; mimeType?: string; url?: string; bitrate?: number; contentLength?: number }>;
    };
    const audio = (data.audioStreams ?? []).filter((f) => f.url);
    const pick =
      audio.find((f) => f.itag === 140) ??
      audio.find((f) => (f.mimeType ?? "").includes("mp4")) ??
      audio[0];
    if (!pick?.url) {
      return { base, ok: false, status: res.status, ms: Date.now() - t0, note: "no_audio" };
    }
    const host = (() => {
      try {
        return new URL(pick.url).host;
      } catch {
        return "badurl";
      }
    })();
    const range = await checkAudioUrl(pick.url);
    return {
      base,
      ok: true,
      status: res.status,
      ms: Date.now() - t0,
      itag: pick.itag,
      mime: (pick.mimeType ?? "").slice(0, 30),
      host,
      range,
      urlStart: pick.url.slice(0, 60),
    };
  } catch (err) {
    return {
      base,
      ok: false,
      ms: Date.now() - t0,
      error: String(err instanceof Error ? err.message : err).slice(0, 80),
    };
  }
}

async function probeCobalt(base: string, videoId: string) {
  const t0 = Date.now();
  try {
    const res = await fetch(base, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ url: `https://www.youtube.com/watch?v=${videoId}`, downloadMode: "audio" }),
      signal: AbortSignal.timeout(9000),
      cache: "no-store",
    });
    const text = await res.text();
    let host = "";
    let range = "";
    let ok = false;
    try {
      const j = JSON.parse(text) as {
        url?: string;
        status?: string;
        error?: { code?: string };
        picker?: Array<{ type?: string; url?: string }>;
      };
      const audioPick = j.picker?.find((p) => p.type === "audio" && p.url);
      const targetUrl = j.url || audioPick?.url || "";
      if (targetUrl && j.status !== "error") {
        try {
          host = new URL(targetUrl).host;
        } catch {
          host = "badurl";
        }
        range = await checkAudioUrl(targetUrl);
        ok = range.startsWith("206");
      }
      return { base, ok, status: res.status, ms: Date.now() - t0, cobalt: j.status, err: j.error?.code, host, range };
    } catch {
      return { base, ok: false, status: res.status, ms: Date.now() - t0, body: text.slice(0, 80) };
    }
  } catch (err) {
    return {
      base,
      ms: Date.now() - t0,
      error: String(err instanceof Error ? err.message : err).slice(0, 80),
    };
  }
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const videoId = searchParams.get("v") ?? "x1ZtIVuHph0";
  const parts = (searchParams.get("parts") ?? "clients,inv,piped,cobalt").split(",");
  const out: Record<string, unknown> = {
    region: `${process.env.VERCEL_REGION ?? ""} | ${req.headers.get("x-vercel-id") ?? ""}`,
    videoId,
    startedAt: new Date().toISOString(),
  };

  if (parts.includes("web")) {
    try {
      const res = await fetch(`https://www.youtube.com/watch?v=${videoId}&hl=en`, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          "Accept-Language": "en-US,en;q=0.9",
        },
        signal: AbortSignal.timeout(10000),
        cache: "no-store",
      });
      const html = await res.text();
      const m = html.match(/ytInitialPlayerResponse\s*=\s*(\{.+?\});/);
      let status = "no_player_response";
      let reason = "";
      let formats = 0;
      if (m) {
        try {
          const pr = JSON.parse(m[1]) as {
            playabilityStatus?: { status?: string; reason?: string };
            streamingData?: { adaptiveFormats?: Array<{ itag?: number; mimeType?: string; url?: string }> };
          };
          status = pr.playabilityStatus?.status ?? "none";
          reason = (pr.playabilityStatus?.reason ?? "").slice(0, 80);
          const af = pr.streamingData?.adaptiveFormats ?? [];
          formats = af.filter((f) => (f.mimeType ?? "").startsWith("audio/")).length;
          out.webAudio = af
            .filter((f) => (f.mimeType ?? "").startsWith("audio/"))
            .map((f) => ({ itag: f.itag, mime: f.mimeType, hasUrl: Boolean(f.url) }))
            .slice(0, 6);
        } catch (e) {
          status = `parse_err:${String(e).slice(0, 40)}`;
        }
      }
      out.web = { http: res.status, status, reason, audioFormats: formats, htmlLen: html.length };
    } catch (e) {
      out.web = { error: String(e instanceof Error ? e.message : e).slice(0, 80) };
    }
  }

  if (parts.includes("hlsx")) {
    const UA =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    const outHls: Record<string, unknown> = {};
    try {
      const home = await fetch("https://soundcloud.com/", {
        headers: { "User-Agent": UA },
        signal: AbortSignal.timeout(10000),
        cache: "no-store",
      });
      const html = await home.text();
      const assets = Array.from(new Set(html.match(/https:\/\/a-v2\.sndcdn\.com\/assets\/[^"'\s]+\.js/g) ?? [])).slice(0, 25);
      let clientId = "";
      await Promise.all(
        assets.map(async (a) => {
          if (clientId) return;
          try {
            const js = await (await fetch(a, { signal: AbortSignal.timeout(8000), cache: "no-store" })).text();
            const m = js.match(/client_id\s*[:=]\s*"([A-Za-z0-9]{24,})"/);
            if (m) clientId = m[1];
          } catch {
            // ignore
          }
        }),
      );
      const tid = Number(searchParams.get("tid") ?? 760194115);
      const tr = await fetch(`https://api-v2.soundcloud.com/tracks/${tid}?client_id=${clientId}`, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(9000),
        cache: "no-store",
      });
      const tj = (await tr.json()) as {
        track_authorization?: string;
        media?: { transcodings?: Array<{ url?: string; format?: { protocol?: string; mime_type?: string }; quality?: string }> };
      };
      const transcodings = tj.media?.transcodings ?? [];
      const hlsT = transcodings.find((t) => t.format?.protocol === "hls" && t.format?.mime_type?.includes("mp4"));
      const t0 = transcodings.find((t) => t.format?.protocol === "hls");
      outHls.ta = tj.track_authorization ? "yes" : "no";
      outHls.transcodings = transcodings.map((t) => `${t.format?.protocol}:${t.format?.mime_type}:${t.quality}`);
      const variants: Array<[string, string]> = [];
      if (hlsT?.url) {
        variants.push(["cid", `${hlsT.url}?client_id=${clientId}`]);
        variants.push(["cid+ta", `${hlsT.url}?client_id=${clientId}&track_authorization=${encodeURIComponent(tj.track_authorization ?? "")}`]);
      }
      if (t0?.url) variants.push(["first+cid", `${t0.url}?client_id=${clientId}`]);
      if (t0?.url) variants.push(["first+cid+ta", `${t0.url}?client_id=${clientId}&track_authorization=${encodeURIComponent(tj.track_authorization ?? "")}`]);
      const probes: unknown[] = [];
      for (const [name, url] of variants) {
        try {
          const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(10000), cache: "no-store" });
          let text = await r.text();
          let finalUrl = url;
          let signedHost = "";
          try {
            const jj = JSON.parse(text) as { url?: string };
            if (jj.url) {
              finalUrl = jj.url;
              signedHost = new URL(jj.url).host;
              const mr = await fetch(jj.url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(10000), cache: "no-store" });
              text = await mr.text();
            }
          } catch {
            // not JSON, already m3u8
          }
          const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
          const uris = Array.from(text.matchAll(/URI="([^"]+)"/g)).map((m) => m[1]);
          const segs = lines.filter((l) => !l.startsWith("#"));
          probes.push({
            name,
            status: r.status,
            signedHost,
            ctype: r.headers.get("content-type"),
            len: text.length,
            lines: lines.length,
            head: lines.slice(0, 16).map((l) => l.slice(0, 130)),
            segCount: segs.length,
            segHosts: Array.from(new Set(segs.map((s) => { try { return new URL(s, finalUrl).host; } catch { return "rel"; } }))),
            seg0: segs[0]?.slice(0, 90),
            uriAttrs: uris.slice(0, 4).map((u) => u.slice(0, 90)),
            keyLines: lines.filter((l) => l.startsWith("#EXT-X-KEY") || l.startsWith("#EXT-X-MAP") || l.startsWith("#EXT-X-SESSION")).map((l) => l.slice(0, 120)),
          });
        } catch (e) {
          probes.push({ name, error: String(e instanceof Error ? e.message : e).slice(0, 70) });
        }
      }
      outHls.probes = probes;
    } catch (e) {
      outHls.error = String(e instanceof Error ? e.message : e).slice(0, 100);
    }
    out.hlsx = outHls;
  }

  if (parts.includes("sc")) {
    const UA =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    const scOut: Record<string, unknown> = {};
    try {
      const home = await fetch("https://soundcloud.com/", {
        headers: { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9" },
        signal: AbortSignal.timeout(10000),
        cache: "no-store",
      });
      const html = await home.text();
      const assets = Array.from(new Set(html.match(/https:\/\/a-v2\.sndcdn\.com\/assets\/[^"'\s]+\.js/g) ?? [])).slice(0, 25);
      scOut.assets = assets.length;
      let clientId = "";
      await Promise.all(
        assets.map(async (a) => {
          if (clientId) return;
          try {
            const js = await (await fetch(a, { signal: AbortSignal.timeout(8000), cache: "no-store" })).text();
            const m = js.match(/client_id\s*[:=]\s*"([A-Za-z0-9]{24,})"/);
            if (m) clientId = m[1];
          } catch {
            // ignore
          }
        }),
      );
      scOut.clientId = clientId ? `found:${clientId.slice(0, 4)}...len${clientId.length}` : "not_found";
      if (clientId) {
        const queries = ["Miyagi Kosandra", "Макс Корж Горы по колено", "Инстасамка За деньги", "Toxi$ ЗНАК", "ЛСП Bullet"];
        const searchOut: unknown[] = [];
        let firstTrackId = 0;
        for (const q of queries) {
          try {
            const r = await fetch(
              `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(q)}&client_id=${clientId}&limit=5&app_locale=en`,
              { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(9000), cache: "no-store" },
            );
            const text = await r.text();
            if (!r.ok) {
              searchOut.push({ q, status: r.status, body: text.slice(0, 100) });
              continue;
            }
            const j = JSON.parse(text) as {
              collection?: Array<{
                id?: number;
                title?: string;
                user?: { username?: string };
                duration?: number;
                full_duration?: number;
                streamable?: boolean;
                access?: string;
                permalink_url?: string;
              }>;
            };
            const items = (j.collection ?? []).map((t) => ({
              id: t.id,
              title: t.title?.slice(0, 50),
              user: t.user?.username,
              dur: Math.round((t.full_duration ?? t.duration ?? 0) / 1000),
              access: t.access,
              streamable: t.streamable,
            }));
            if (!firstTrackId && items[0]?.id) firstTrackId = items[0].id;
            searchOut.push({ q, count: items.length, items: items.slice(0, 3) });
          } catch (e) {
            searchOut.push({ q, error: String(e instanceof Error ? e.message : e).slice(0, 60) });
          }
        }
        scOut.search = searchOut;
        const tid = Number(searchParams.get("tid") ?? 0) || firstTrackId;
        if (tid) {
          scOut.tid = tid;
          const trackRes = await fetch(
            `https://api-v2.soundcloud.com/tracks/${tid}?client_id=${clientId}`,
            { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(9000), cache: "no-store" },
          );
          const trackText = await trackRes.text();
          let ta = "";
          let transcodingUrls: Array<{ url: string; protocol: string; mime: string; quality: string; snipped: boolean }> = [];
          try {
            const tj = JSON.parse(trackText) as {
              track_authorization?: string;
              streamable?: boolean;
              access?: string;
              policy?: string;
              genre?: string;
              duration?: number;
              label_name?: string;
              media?: {
                transcodings?: Array<{
                  url?: string;
                  format?: { protocol?: string; mime_type?: string };
                  quality?: string;
                  snipped?: boolean;
                }>;
              };
            };
            ta = tj.track_authorization ?? "";
            transcodingUrls = (tj.media?.transcodings ?? [])
              .filter((t) => t.url)
              .map((t) => ({
                url: t.url!,
                protocol: t.format?.protocol ?? "",
                mime: t.format?.mime_type ?? "",
                quality: t.quality ?? "",
                snipped: Boolean(t.snipped),
              }));
            scOut.track = {
              status: trackRes.status,
              streamable: tj.streamable,
              access: tj.access,
              policy: tj.policy,
              genre: tj.genre,
              dur: tj.duration,
              label: tj.label_name,
              hasAuth: Boolean(ta),
              transcodings: transcodingUrls.map((t) => `${t.protocol}:${t.mime}:${t.quality}:snipped=${t.snipped}`),
            };
          } catch {
            scOut.track = { status: trackRes.status, body: trackText.slice(0, 120) };
          }
          scOut.transcodingProbes = await Promise.all(
            transcodingUrls.slice(0, 6).map(async (t) => {
              const t0 = Date.now();
              try {
                const r = await fetch(`${t.url}?client_id=${clientId}`, {
                  headers: { Accept: "application/json" },
                  signal: AbortSignal.timeout(9000),
                  cache: "no-store",
                });
                const text = await r.text();
                if (!r.ok) return { kind: `${t.protocol}:${t.mime}`, status: r.status, body: text.slice(0, 80), ms: Date.now() - t0 };
                const j = JSON.parse(text) as { url?: string };
                const signed = j.url ?? "";
                let check = "";
                if (signed) {
                  try {
                    const sr = await fetch(signed, {
                      headers: { Range: "bytes=0-2047", "User-Agent": UA },
                      signal: AbortSignal.timeout(9000),
                      cache: "no-store",
                    });
                    const buf = await sr.arrayBuffer();
                    check = `${sr.status}:${(sr.headers.get("content-type") ?? "").split(";")[0]}:${buf.byteLength}b:${(sr.headers.get("content-range") ?? "").slice(0, 30)}`;
                    const head = new TextDecoder().decode(buf.slice(0, 40)).replace(/\s+/g, " ");
                    if (head.startsWith("#EXTM3U")) check += `:m3u8[${head.slice(0, 30)}]`;
                  } catch (e) {
                    check = `err:${String(e instanceof Error ? e.message : e).slice(0, 50)}`;
                  }
                }
                return { kind: `${t.protocol}:${t.mime}:${t.quality}:snipped=${t.snipped}`, status: r.status, signed: signed.slice(0, 80), signedHost: signed ? (() => { try { return new URL(signed).host; } catch { return "bad"; } })() : "", check, ms: Date.now() - t0 };
              } catch (e) {
                return { kind: `${t.protocol}:${t.mime}`, error: String(e instanceof Error ? e.message : e).slice(0, 60), ms: Date.now() - t0 };
              }
            }),
          );
          const probeJson = async (name: string, url: string) => {
            try {
              const r = await fetch(url, {
                headers: { Accept: "application/json" },
                signal: AbortSignal.timeout(9000),
                cache: "no-store",
              });
              const text = await r.text();
              if (!r.ok) return { name, status: r.status, body: text.slice(0, 80) };
              const j = JSON.parse(text) as {
                url?: string;
                hls?: { url?: string };
                progressive?: Array<{ url?: string; quality?: string; format?: { protocol?: string; mime_type?: string } }>;
                transcodings?: Array<{ url?: string; format?: { protocol?: string; mime_type?: string }; quality?: string; snipped?: boolean }>;
              };
              const prog = j.progressive ?? [];
              let progCheck = "";
              let hlsCheck = "";
              if (prog[0]?.url) progCheck = await checkAudioUrl(prog[0].url);
              const hlsUrl = j.hls?.url ?? j.url ?? "";
              if (hlsUrl) {
                try {
                  const mr = await fetch(hlsUrl, { signal: AbortSignal.timeout(9000), cache: "no-store" });
                  const mt = await mr.text();
                  hlsCheck = `${mr.status}:${mt.slice(0, 50).replace(/\s+/g, " ")}`;
                } catch (e) {
                  hlsCheck = `err:${String(e).slice(0, 40)}`;
                }
              }
              return {
                name,
                status: r.status,
                hls: hlsUrl ? hlsUrl.slice(0, 70) : "",
                hlsCheck,
                progressive: prog.length,
                progCheck,
                prog0: prog[0]?.url ? `${prog[0].quality}:${prog[0].format?.mime_type}:${prog[0].url.slice(0, 70)}` : "",
                transcodings: (j.transcodings ?? []).map((t) => `${t.format?.protocol}:${t.format?.mime_type}:${t.quality}:snipped=${t.snipped}`),
              };
            } catch (e) {
              return { name, error: String(e instanceof Error ? e.message : e).slice(0, 70) };
            }
          };
          const enc = encodeURIComponent(ta);
          scOut.streams = await Promise.all([
            probeJson("streams-plain", `https://api-v2.soundcloud.com/tracks/${tid}/streams?client_id=${clientId}`),
            probeJson("streams-auth", `https://api-v2.soundcloud.com/tracks/${tid}/streams?client_id=${clientId}&track_authorization=${enc}`),
            probeJson("media-hls", `https://api-v2.soundcloud.com/media/soundcloud:tracks:${tid}/${enc}/stream/hls?client_id=${clientId}`),
            probeJson("media-prog", `https://api-v2.soundcloud.com/media/soundcloud:tracks:${tid}/${enc}/stream/progressive?client_id=${clientId}`),
          ]);
        }
      }
    } catch (e) {
      scOut.error = String(e instanceof Error ? e.message : e).slice(0, 80);
    }
    out.sc = scOut;
  }

  if (parts.includes("vk")) {
    try {
      const r = await fetch(`https://m.vk.com/audio?act=search&q=${encodeURIComponent("miyagi kosandra")}`, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
          "Accept-Language": "ru-RU,ru;q=0.9",
        },
        signal: AbortSignal.timeout(10000),
        cache: "no-store",
      });
      const html = await r.text();
      const title = html.match(/<title>([^<]*)<\/title>/)?.[1] ?? "";
      out.vk = {
        status: r.status,
        len: html.length,
        title,
        hasLoginForm: /login/i.test(html),
        hasAudio: /audio_play|audio_item|audios/i.test(html),
        snippet: html.replace(/\s+/g, " ").slice(0, 200),
      };
    } catch (e) {
      out.vk = { error: String(e instanceof Error ? e.message : e).slice(0, 80) };
    }
  }

  if (parts.includes("dl")) {
    const watch = `https://www.youtube.com/watch?v=${videoId}`;
    const UA =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    const probe = async (name: string, url: string, init?: RequestInit) => {
      const t0 = Date.now();
      try {
        const res = await fetch(url, {
          ...init,
          headers: { "User-Agent": UA, ...(init?.headers ?? {}) },
          signal: AbortSignal.timeout(10000),
          cache: "no-store",
        });
        const text = await res.text();
        return { name, status: res.status, ms: Date.now() - t0, len: text.length, body: text.replace(/\s+/g, " ").slice(0, 180) };
      } catch (e) {
        return { name, ms: Date.now() - t0, error: String(e instanceof Error ? e.message : e).slice(0, 70) };
      }
    };
    const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
    const resArr = await Promise.all([
      probe("y2mate-analyze", "https://www.y2mate.com/mates/analyzeV2/ajax", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Requested-With": "XMLHttpRequest", Origin: "https://www.y2mate.com", Referer: "https://www.y2mate.com/en" },
        body: form({ k_query: watch, k_page: "home", hl: "en", q_auto: "0" }),
      }),
      probe("y2mate-nu", "https://y2mate.nu/mates/analyzeV2/ajax", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Requested-With": "XMLHttpRequest" },
        body: form({ k_query: watch, k_page: "home", hl: "en", q_auto: "0" }),
      }),
      probe("yt1s-search", "https://yt1s.com/api/ajaxSearch/index", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Requested-With": "XMLHttpRequest", Origin: "https://yt1s.com", Referer: "https://yt1s.com/en" },
        body: form({ q: watch, vt: "mp3" }),
      }),
      probe("yt5s-search", "https://yt5s.io/api/ajaxSearch", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Requested-With": "XMLHttpRequest", Origin: "https://yt5s.io", Referer: "https://yt5s.io/en" },
        body: form({ q: watch, vt: "mp3" }),
      }),
      probe("ssvid-search", "https://ssvid.net/api/ajax/search", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Requested-With": "XMLHttpRequest", Origin: "https://ssvid.net", Referer: "https://ssvid.net/en" },
        body: form({ query: watch, vt: "mp3" }),
      }),
      probe("mp3youtube-search", "https://mp3youtube.cc/api/ajax/search", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Requested-With": "XMLHttpRequest" },
        body: form({ query: watch, vt: "mp3" }),
      }),
      probe("loader-to", `https://loader.to/ajax/download.php?format=mp3&url=${encodeURIComponent(watch)}`, {
        headers: { Accept: "application/json" },
      }),
      probe("cnvmp3", "https://cnvmp3.com/fetch.php", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Requested-With": "XMLHttpRequest", Origin: "https://cnvmp3.com", Referer: "https://cnvmp3.com/" },
        body: form({ video_id: watch, format: "mp3" }),
      }),
      probe("vevioz", `https://api.vevioz.com/api/button/mp3/${videoId}`),
      probe("cobalt-old", "https://co.wuk.sh/api/json", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ url: watch, isAudioOnly: true }),
      }),
      probe("soundcloud-home", "https://soundcloud.com/"),
      probe("soundcloud-api", "https://api-v2.soundcloud.com/search/tracks?q=test&limit=1"),
      probe("vk-audio-search", `https://m.vk.com/audio?act=search&q=${encodeURIComponent("miyagi kosandra")}`),
    ]);
    out.dl = resArr;
  }

  if (parts.includes("embed")) {
    const variants: Array<[string, string]> = [
      ["www-embed", `https://www.youtube.com/embed/${videoId}`],
      ["nocookie-embed", `https://www.youtube-nocookie.com/embed/${videoId}`],
      ["m-watch", `https://m.youtube.com/watch?v=${videoId}`],
      ["music-watch", `https://music.youtube.com/watch?v=${videoId}`],
      ["www-bpctr", `https://www.youtube.com/watch?v=${videoId}&bpctr=9999999999&has_verified=1`],
    ];
    const embedOut: Record<string, unknown> = {};
    await Promise.all(
      variants.map(async ([name, url]) => {
        try {
          const res = await fetch(url, {
            headers: {
              "User-Agent":
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
              "Accept-Language": "en-US,en;q=0.9",
            },
            signal: AbortSignal.timeout(10000),
            cache: "no-store",
          });
          const html = await res.text();
          const m =
            html.match(/ytInitialPlayerResponse\s*=\s*(\{.+?\});/) ??
            html.match(/ytInitialPlayerResponse\s*=\s*(\{.+?\})\s*<\/script>/);
          let status = "no_player_response";
          let reason = "";
          let audio = 0;
          let video = 0;
          let audioUrlSample = "";
          let audioItags = "";
          if (m) {
            try {
              const pr = JSON.parse(m[1]) as {
                playabilityStatus?: { status?: string; reason?: string };
                streamingData?: { adaptiveFormats?: Array<{ itag?: number; mimeType?: string; url?: string; signatureCipher?: string }> };
              };
              status = pr.playabilityStatus?.status ?? "none";
              reason = (pr.playabilityStatus?.reason ?? "").slice(0, 70);
              const af = pr.streamingData?.adaptiveFormats ?? [];
              const a = af.filter((f) => (f.mimeType ?? "").startsWith("audio/"));
              const v = af.filter((f) => (f.mimeType ?? "").startsWith("video/"));
              audio = a.length;
              video = v.length;
              audioItags = a.map((f) => f.itag).join(",");
              const first = a[0];
              if (first?.url) {
                audioUrlSample = `url:${new URL(first.url).host}`;
                const rr = await checkAudioUrl(first.url);
                audioUrlSample += ` range=${rr}`;
              } else if (first?.signatureCipher) {
                audioUrlSample = "cipher";
              }
            } catch (e) {
              status = `parse_err:${String(e).slice(0, 40)}`;
            }
          }
          embedOut[name] = { http: res.status, status, reason, audio, video, audioItags, audioUrlSample, htmlLen: html.length };
        } catch (e) {
          embedOut[name] = { error: String(e instanceof Error ? e.message : e).slice(0, 70) };
        }
      }),
    );
    out.embed = embedOut;
  }

  if (parts.includes("clients")) {
    const { Innertube } = await import("youtubei.js");
    const clients = [
      "ANDROID_VR",
      "VISIONOS",
      "IOS",
      "TV",
      "TV_SIMPLY",
      "WEB",
      "MWEB",
      "ANDROID",
      "YTMUSIC",
      "YTSTUDIO_ANDROID",
      "WEB_CREATOR",
      "WEB_EMBEDDED",
      "TV_EMBEDDED",
      "YTKIDS",
    ];
    const results: Record<string, unknown> = {};
    await Promise.allSettled(
      clients.map(async (client) => {
        const t0 = Date.now();
        try {
          const yt: Innertube = await Innertube.create({ retrieve_player: true });
          const info = await yt.getInfo(videoId, { client: client as never });
          const status = info.playability_status?.status ?? "unknown";
          const reason = (info.playability_status?.reason ?? "").slice(0, 70);
          const formats = info.streaming_data?.adaptive_formats ?? [];
          const audio = formats.filter((f) => (f.mime_type ?? "").startsWith("audio/"));
          let decipher = "";
          const fmt = audio.find((f) => f.itag === 140) ?? audio[0];
          if (fmt) {
            try {
              const u = await fmt.decipher(yt.session.player);
              decipher = u ? `url:${new URL(u).host}:${u.length}` : "empty";
            } catch (e) {
              decipher = `err:${String(e instanceof Error ? e.message : e).slice(0, 50)}`;
            }
          }
          results[client] = {
            status,
            reason,
            audioItags: audio.map((f) => f.itag),
            decipher,
            ms: Date.now() - t0,
          };
        } catch (e) {
          results[client] = {
            error: String(e instanceof Error ? e.message : e).replace(/\s+/g, " ").slice(0, 90),
            ms: Date.now() - t0,
          };
        }
      }),
    );
    out.clients = results;
  }

  if (parts.includes("inv")) {
    out.invidious = await Promise.all(INVIDIOUS.map((b) => probeInvidious(b, videoId)));
  }
  if (parts.includes("piped")) {
    out.piped = await Promise.all(PIPED.map((b) => probePiped(b, videoId)));
  }
  if (parts.includes("cobalt")) {
    out.cobalt = await Promise.all(COBALT.map((b) => probeCobalt(b, videoId)));
  }

  if (parts.includes("meta")) {
    // 1) Списки инстансов
    const listResults: Record<string, unknown> = {};
    try {
      const r = await fetch("https://instances.cobalt.best/instances.json", {
        signal: AbortSignal.timeout(8000),
        cache: "no-store",
      });
      const text = await r.text();
      listResults.cobaltList = { status: r.status, len: text.length, sample: text.slice(0, 120) };
      try {
        const arr = JSON.parse(text) as Array<{
          api?: string;
          protocol?: string;
          online?: boolean;
          score?: number;
          trust?: number;
        }>;
        const bases = Array.from(
          new Set(
            arr
              .filter((x) => x.api && (x.protocol === "https" || !x.protocol))
              .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
              .map((x) => x.api!.replace(/\/$/, "")),
          ),
        );
        listResults.cobaltBases = bases.length;
        const probes = await Promise.all(bases.slice(0, 30).map((b) => probeCobalt(b, videoId)));
        out.cobaltListProbes = probes.filter((p) => (p as { ok?: boolean }).ok);
        listResults.cobaltOkCount = probes.filter((p) => (p as { ok?: boolean }).ok).length;
      } catch (e) {
        listResults.cobaltParseErr = String(e).slice(0, 80);
      }
    } catch (e) {
      listResults.cobaltListErr = String(e instanceof Error ? e.message : e).slice(0, 80);
    }
    try {
      const r = await fetch("https://api.invidious.io/instances.json?sort_by=health", {
        signal: AbortSignal.timeout(8000),
        cache: "no-store",
      });
      const arr = (await r.json()) as Array<[string, { uri?: string; api?: boolean; type?: string }]>;
      const bases = arr
        .filter((x) => x[1]?.uri && x[1]?.type === "https")
        .map((x) => x[1].uri!.replace(/\/$/, ""));
      listResults.invidiousBases = bases.length;
      const probes = await Promise.all(bases.map((b) => probeInvidious(b, videoId)));
      out.invidiousListProbes = probes.filter((p) => (p as { ok?: boolean }).ok);
      listResults.invidiousOkCount = probes.filter((p) => (p as { ok?: boolean }).ok).length;
    } catch (e) {
      listResults.invidiousListErr = String(e instanceof Error ? e.message : e).slice(0, 80);
    }
    try {
      const r = await fetch("https://piped-instances.kavin.rocks/", {
        signal: AbortSignal.timeout(8000),
        cache: "no-store",
      });
      const arr = (await r.json()) as Array<{ api_url?: string; name?: string }>;
      const bases = Array.from(new Set(arr.map((x) => (x.api_url ?? "").replace(/\/$/, "")).filter(Boolean)));
      listResults.pipedBases = bases.length;
      const probes = await Promise.all(bases.slice(0, 30).map((b) => probePiped(b, videoId)));
      out.pipedListProbes = probes.filter((p) => (p as { ok?: boolean }).ok);
      listResults.pipedOkCount = probes.filter((p) => (p as { ok?: boolean }).ok).length;
    } catch (e) {
      listResults.pipedListErr = String(e instanceof Error ? e.message : e).slice(0, 80);
    }
    out.lists = listResults;
  }

  return NextResponse.json(out);
}
