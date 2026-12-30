import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

interface Candidate {
  id: string;
  title: string;
  channel: string;
  score: number;
}

function collectVideoRenderers(node: unknown, out: Array<Record<string, unknown>>) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) collectVideoRenderers(item, out);
    return;
  }
  const obj = node as Record<string, unknown>;
  if (obj.videoRenderer && typeof obj.videoRenderer === "object") {
    out.push(obj.videoRenderer as Record<string, unknown>);
  }
  for (const val of Object.values(obj)) {
    if (val && typeof val === "object") collectVideoRenderers(val, out);
  }
}

function readText(field: unknown): string {
  if (!field || typeof field !== "object") return "";
  const f = field as {
    simpleText?: string;
    runs?: Array<{ text?: string }>;
  };
  if (typeof f.simpleText === "string") return f.simpleText;
  if (Array.isArray(f.runs)) return f.runs.map((r) => r.text ?? "").join("");
  return "";
}

function scoreCandidate(title: string, channel: string, query: string): number {
  const t = title.toLowerCase();
  const c = channel.toLowerCase();
  const q = query.toLowerCase();
  let score = 0;

  if (c.endsWith("- topic") || c.includes(" - topic")) score += 80;
  if (/\bofficial audio\b|\(audio\)|\[audio\]|\bаудио\b/.test(t)) score += 45;
  else if (/\baudio\b/.test(t)) score += 20;
  if (/\blyrics?\b|\bтекст\b/.test(t)) score += 10;

  const badPatterns: Array<[RegExp, string]> = [
    [/\bofficial (music )?video\b|\bmusic video\b|\bклип\b|\bmv\b/, "клип"],
    [/\blive\b|\bconcert\b|\bконцерт\b/, "live"],
    [/\bsped up\b|\bslowed\b|\breverb\b|\bnightcore\b/, "slowed"],
    [/\bremix\b|\bремикс\b/, "remix"],
    [/\bcover\b|\bкавер\b|\bkaraoke\b|\bкараоке\b|\binstrumental\b|\bминус\b/, "cover"],
    [/\breaction\b|\bреакция\b|\bshorts\b|#shorts/, "shorts"],
  ];

  for (const [rx, keyword] of badPatterns) {
    if (rx.test(t) && !q.includes(keyword)) {
      score -= 40;
    }
  }

  return score;
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const rawQ = (searchParams.get("q") ?? "").trim();
  if (!rawQ) return NextResponse.json({ videoId: null });

  const searchQ = /\baudio\b|\btopic\b/i.test(rawQ) ? rawQ : `${rawQ} Topic audio`;

  try {
    const host = "www." + "youtube.com";
    const url = "https://" + host + "/results?search_query=" + encodeURIComponent(searchQ);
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
    const candidates: Candidate[] = [];
    const seen = new Set<string>();

    const initMatch = html.match(/var ytInitialData = (\{[\s\S]*?\});<\/script>/);
    if (initMatch) {
      try {
        const parsed = JSON.parse(initMatch[1]) as unknown;
        const renderers: Array<Record<string, unknown>> = [];
        collectVideoRenderers(parsed, renderers);
        for (const r of renderers) {
          const id = typeof r.videoId === "string" ? r.videoId : "";
          if (!/^[a-zA-Z0-9_-]{11}$/.test(id) || seen.has(id)) continue;
          seen.add(id);
          const title = readText(r.title);
          const channel = readText(r.ownerText) || readText(r.longBylineText);
          candidates.push({
            id,
            title,
            channel,
            score: scoreCandidate(title, channel, rawQ),
          });
        }
      } catch {
        // переходим к запасному парсингу ниже
      }
    }

    if (candidates.length === 0) {
      const ids = [...new Set([...html.matchAll(/"videoId":"([a-zA-Z0-9_-]{11})"/g)].map((m) => m[1]))];
      for (const id of ids.slice(0, 6)) {
        candidates.push({ id, title: "", channel: "", score: 0 });
      }
    }

    candidates.sort((a, b) => b.score - a.score);

    for (const item of candidates.slice(0, 6)) {
      const checkUrl =
        "https://" +
        host +
        "/oembed?format=json&url=" +
        encodeURIComponent("https://" + host + "/watch?v=" + item.id);
      const check = await fetch(checkUrl, { cache: "no-store" });
      if (check.ok) {
        return NextResponse.json({
          videoId: item.id,
          title: item.title,
          channel: item.channel,
        });
      }
    }

    return NextResponse.json({ videoId: candidates[0]?.id ?? null });
  } catch {
    return NextResponse.json({ videoId: null });
  }
}