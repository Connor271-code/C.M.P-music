import { NextResponse } from "next/server";
import type { Innertube } from "youtubei.js";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

interface Candidate {
  id: string;
  title: string;
  channel: string;
  description: string;
  durationSec: number;
  isTopicAudio: boolean;
  rank: number;
}

function parseIsoDurationSec(iso: string): number {
  const m = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!m) return 0;
  return Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
}

function normalize(input: string): string {
  return input
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

// Явный «мусор»: ремиксы, замедления, каверы, сборники и т.п.
const SPAM_STRONG =
  /\b(remix|slowed|reverb|sped up|speed up|nightcore|8d|bass boosted|bass boost|bass|mashup|cover|karaoke|instrumental|minus|минус|караоке|кавер|ремикс|реакция|reaction|разбор|перевод|tradução|traducao|translation|tribute|best tracks|best of|top \d+|compilation|подборка|mixtape|playlist|сборник|teaser|тизер|shorts|loop|meme|phonk|tiktok|parody|пародия|acapella|а капелла|демо|demo|preview|version|версия)\b/i;

const SPAM_MEDIA =
  /\b(official )?(music )?video\b|\bclip\b|\bклип\b|\bmv\b|\blive\b|\bconcert\b|\bконцерт\b|\blyrics?\b|\bлирика\b|\bтекст\b/i;

const SPAM_CHANNEL =
  /(sped up|slowed|reverb|nightcore|remix|bass|phonk|tiktok|lyrics|music mix|playlist|сборник|караоке|karaoke|cover|compilation|подборка)/i;

function scoreCandidate(
  c: Candidate,
  artist: string,
  songTitle: string,
  targetDurationSec: number,
): number {
  const tNorm = normalize(c.title);
  const chNorm = normalize(c.channel);
  const aNorm = normalize(artist);
  const sNorm = normalize(songTitle);

  let score = 0;

  if (c.isTopicAudio) score += 280;

  // Канал совпадает с исполнителем (у Topic-каналов название = имя артиста)
  if (aNorm && chNorm) {
    if (chNorm === aNorm || chNorm.includes(aNorm) || aNorm.includes(chNorm)) {
      score += 80;
    }
  }

  // Название совпадает с песней
  if (sNorm) {
    if (tNorm === sNorm) {
      score += 90;
    } else if (tNorm.includes(sNorm)) {
      score += 60;
    } else {
      const sTokens = sNorm.split(" ").filter((t) => t.length >= 3);
      if (sTokens.length > 0) {
        const tTokens = tNorm.split(" ");
        const hits = sTokens.filter((t) =>
          tTokens.some((x) => x === t || x.startsWith(t) || t.startsWith(x)),
        ).length;
        score += Math.round((50 * hits) / sTokens.length) - 25;
      }
    }
  }

  if (aNorm && tNorm.includes(aNorm)) score += 15;

  // Длительность — самый надёжный признак «того самого» трека
  if (c.durationSec > 0) {
    if (targetDurationSec > 30) {
      const diff = Math.abs(c.durationSec - targetDurationSec);
      if (diff <= 2) score += 130;
      else if (diff <= 5) score += 90;
      else if (diff <= 12) score += 30;
      else if (diff > 20) score -= 160;
    } else if (c.durationSec < 45) {
      score -= 40;
    }
  }

  // Мусорные слова проверяем только в «добавках» к названию/каналу,
  // чтобы не штрафовать сам трек (например, слово «Remix» в названии песни)
  let titleExtra = tNorm;
  let channelExtra = chNorm;
  if (aNorm) {
    titleExtra = titleExtra.replace(aNorm, " ");
    channelExtra = channelExtra.replace(aNorm, " ");
  }
  if (sNorm) titleExtra = titleExtra.replace(sNorm, " ");

  if (SPAM_STRONG.test(titleExtra) || SPAM_STRONG.test(channelExtra)) score -= 280;
  if (SPAM_MEDIA.test(titleExtra)) score -= 110;
  if (SPAM_CHANNEL.test(channelExtra)) score -= 220;

  // Чуть-чуть предпочитаем верхние результаты поиска
  score += Math.max(0, 20 - c.rank) * 2;

  return score;
}

function pickBest(
  candidates: Candidate[],
  artist: string,
  songTitle: string,
  durationSec: number,
): { candidate: Candidate; score: number } | null {
  let best: Candidate | null = null;
  let bestScore = -Infinity;
  for (const c of candidates) {
    const s = scoreCandidate(c, artist, songTitle, durationSec);
    if (s > bestScore) {
      best = c;
      bestScore = s;
    }
  }
  return best && bestScore >= 65 ? { candidate: best, score: bestScore } : null;
}

let sessionPromise: Promise<Innertube> | null = null;

async function getSession(): Promise<Innertube> {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      const { Innertube } = await import("youtubei.js");
      return Innertube.create();
    })().catch((err) => {
      sessionPromise = null;
      throw err;
    });
  }
  return sessionPromise;
}

interface RawSearchVideo {
  video_id?: string;
  title?: { toString?: () => string };
  author?: { name?: string };
  duration?: { seconds?: number };
  is_live?: boolean;
  is_upcoming?: boolean;
}

/**
 * Поиск через InnerTube (тот же протокол, что у клиентов YouTube).
 * Работает без YOUTUBE_API_KEY, поэтому сервер не зависит от ключа.
 */
async function searchViaInnerTube(
  rawQ: string,
  artist: string,
  songTitle: string,
  durationSec: number,
): Promise<Candidate[]> {
  const yt = await getSession();
  const res = await yt.search(`${rawQ} Topic audio`, { type: "video" });
  const videos = (res.videos ?? []) as unknown as RawSearchVideo[];
  const out: Candidate[] = [];
  let rank = 0;
  for (const v of videos) {
    const id = v.video_id ?? "";
    if (!/^[A-Za-z0-9_-]{11}$/.test(id)) continue;
    if (v.is_live || v.is_upcoming) continue;
    const title = v.title?.toString?.() ?? "";
    const channel = v.author?.name ?? "";
    const len = Number(v.duration?.seconds ?? 0) || 0;
    if (!title || len <= 0 || len > 3600) continue;
    out.push({
      id,
      title,
      channel,
      description: "",
      durationSec: len,
      isTopicAudio: false,
      rank: rank++,
    });
  }
  return out;
}

async function searchViaYouTubeApi(
  rawQ: string,
  durationSec: number,
  apiKey: string,
): Promise<Candidate[]> {
  const apiBase = "https://www." + "googleapis.com" + "/youtube/v3";
  const params = new URLSearchParams({
    part: "snippet",
    type: "video",
    videoEmbeddable: "true",
    maxResults: "15",
    q: `${rawQ} Topic audio`,
    key: apiKey,
  });

  const res = await fetch(`${apiBase}/search?${params.toString()}`, { cache: "no-store" });
  if (!res.ok) return [];

  const data = (await res.json()) as {
    items?: Array<{
      id?: { videoId?: string };
    }>;
  };

  const ids = (data.items ?? [])
    .map((item) => item.id?.videoId ?? "")
    .filter((id) => /^[a-zA-Z0-9_-]{11}$/.test(id));
  if (ids.length === 0) return [];

  const detailsParams = new URLSearchParams({
    part: "contentDetails,snippet",
    id: ids.join(","),
    key: apiKey,
  });
  const detailsRes = await fetch(`${apiBase}/videos?${detailsParams.toString()}`, {
    cache: "no-store",
  });
  if (!detailsRes.ok) return [];

  const detailsData = (await detailsRes.json()) as {
    items?: Array<{
      id?: string;
      snippet?: {
        title?: string;
        channelTitle?: string;
        description?: string;
      };
      contentDetails?: { duration?: string };
    }>;
  };

  return (detailsData.items ?? [])
    .filter((item) => item.id)
    .map((item, index) => {
      const title = item.snippet?.title ?? "";
      const channel = item.snippet?.channelTitle ?? "";
      const description = item.snippet?.description ?? "";
      const dLow = description.toLowerCase();
      const chLow = channel.toLowerCase();
      const isTopicAudio =
        chLow.endsWith("- topic") ||
        chLow.includes(" - topic") ||
        dLow.includes("provided to youtube by") ||
        dLow.includes("auto-generated by youtube");
      const lenSec = parseIsoDurationSec(item.contentDetails?.duration ?? "");
      return {
        id: item.id!,
        title,
        channel,
        description,
        durationSec: lenSec,
        // Topic-аудио с несовпавшей длительностью не должен перебивать точный трек
        isTopicAudio:
          isTopicAudio &&
          !(durationSec > 30 && lenSec > 0 && Math.abs(lenSec - durationSec) > 20),
        rank: index,
      };
    });
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const rawQ = (searchParams.get("q") ?? "").trim();
  const artist = (searchParams.get("artist") ?? "").trim();
  const title = (searchParams.get("title") ?? "").trim();
  const durationSec = Math.max(0, Math.round(Number(searchParams.get("durationSec") ?? "0") || 0));
  if (!rawQ) return NextResponse.json({ videoId: null });

  const songTitle = title || rawQ;
  const apiKey = process.env.YOUTUBE_API_KEY?.trim() ?? "";
  let fallbackSource = "no_topic_match";

  // 1) InnerTube — основной путь: работает без ключа и без VPN на сервере
  try {
    const candidates = await searchViaInnerTube(rawQ, artist, songTitle, durationSec);
    const best = pickBest(candidates, artist, songTitle, durationSec);
    if (best) {
      return NextResponse.json({
        videoId: best.candidate.id,
        title: best.candidate.title,
        channel: best.candidate.channel,
        durationSec: best.candidate.durationSec,
        isTopicAudio: best.candidate.isTopicAudio,
        source: "innertube",
      });
    }
  } catch {
    fallbackSource = "innertube_error";
  }

  // 2) YouTube Data API v3 — запасной путь, если ключ доступен
  if (apiKey) {
    try {
      const apiCandidates = await searchViaYouTubeApi(rawQ, durationSec, apiKey);
      const best = pickBest(apiCandidates, artist, songTitle, durationSec);
      if (best) {
        return NextResponse.json({
          videoId: best.candidate.id,
          title: best.candidate.title,
          channel: best.candidate.channel,
          durationSec: best.candidate.durationSec,
          isTopicAudio: best.candidate.isTopicAudio,
          source: "youtube_api_v3",
        });
      }
    } catch {
      fallbackSource = "error";
    }
  }

  return NextResponse.json({ videoId: null, source: fallbackSource });
}
