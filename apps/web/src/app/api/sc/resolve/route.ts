import { NextResponse } from "next/server";
import {
  getSoundCloudTrack,
  isPlayableSoundCloudTrack,
  searchSoundCloudTracks,
  type ScTrack,
} from "@/lib/soundcloud";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

function normalize(input: string): string {
  return input
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Убирает уточнения из названия, которых обычно нет в названии на SoundCloud:
 * «(из фильма …)», «(Remastered 1998)», «[Bonus]», хвосты после « - ».
 */
function cleanTitle(input: string): string {
  return input
    .replace(/[([{][^)\]}]*[)\]}]+/g, " ")
    .replace(/\s[-–—]\s.*$/, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const SPAM_STRONG =
  /\b(remix|rmx|slowed|reverb|sped up|speed up|nightcore|8d|bass boosted|bass boost|mashup|cover|karaoke|instrumental|minus|минус|караоке|remake|ремикс|перепев|reaction|reupload|залив|перезалив|traducao|translation|tribute|best tracks|best of|top \d+|compilation|playlist|сборник|mixtape|teaser|тизер|shorts|loop|meme|phonk|tiktok|parody|пародия|acapella|акапелла|a cappella|demo|preview|snippet|version|версия|edit|flip|bootleg|mashup|megamix|dj mix|mix)\b/i;

const SPAM_MEDIA =
  /\b(official )?(music )?video\b|\bclip\b|\bклип\b|\bmv\b|\blive\b|\bconcert\b|\bконцерт\b|\bвыступление\b|\blyrics?\b|\bтекст\b|\bкараоке\b/i;

function scoreTrack(
  t: ScTrack,
  artist: string,
  songTitle: string,
  targetDurationSec: number,
): number {
  const rawTitle = t.title ?? "";
  const title = normalize(rawTitle);
  const user = normalize(t.user?.username ?? "");
  const pubArtist = normalize(t.publisher_metadata?.artist ?? "");
  const album = normalize(t.publisher_metadata?.album_title ?? "");
  const a = normalize(artist);
  const s = normalize(songTitle);

  let score = 0;

  // Совпадение названия
  if (s) {
    if (title === s) {
      score += 100;
    } else if (title.includes(s)) {
      score += 70;
    } else {
      const sTokens = s.split(" ").filter((x) => x.length >= 3);
      if (sTokens.length > 0) {
        const tTokens = title.split(" ");
        const hits = sTokens.filter((tok) =>
          tTokens.some((x) => x === tok || x.startsWith(tok) || tok.startsWith(x)),
        ).length;
        score += Math.round((50 * hits) / sTokens.length) - 25;
      }
    }
  }

  // Совпадение исполнителя: ник загрузчика, издатель или название
  if (a) {
    const userMatch = Boolean(user) && (user === a || user.includes(a) || a.includes(user));
    const pubMatch = Boolean(pubArtist) && (pubArtist === a || pubArtist.includes(a) || a.includes(pubArtist));
    const titleMatch = title.includes(a);
    const aTokens = a.split(" ").filter((x) => x.length >= 2);
    const haystack = `${user} ${pubArtist} ${title} ${album}`;
    const hits = aTokens.filter((tok) => haystack.includes(tok)).length;
    if (userMatch || pubMatch) score += 70;
    else if (titleMatch) score += 45;
    else if (aTokens.length > 0 && hits === aTokens.length) score += 25;
    else if (hits > 0) score += 5;
    else score -= 40;
  }

  // Длительность: главный ориентир против ремиксов/обрезок
  const dur = Number(t.full_duration ?? t.duration ?? 0) / 1000;
  if (targetDurationSec > 30 && dur > 0) {
    const diff = Math.abs(dur - targetDurationSec);
    if (diff <= 2) score += 120;
    else if (diff <= 5) score += 80;
    else if (diff <= 12) score += 20;
    else if (diff > 25) score -= 150;
  }

  // Лишние «шумные» слова в названии, которых нет в исходном запросе
  const target = normalize(`${artist} ${songTitle}`);
  const titleLower = rawTitle.toLowerCase();
  if (SPAM_STRONG.test(titleLower) && !SPAM_STRONG.test(target)) score -= 180;
  if (SPAM_MEDIA.test(titleLower) && !SPAM_MEDIA.test(target)) score -= 110;

  if (t.streamable === false || t.access === "blocked") score -= 400;
  if (t.user?.verified) score += 15;
  if (typeof t.playback_count === "number" && t.playback_count > 0) {
    score += Math.min(10, Math.log10(t.playback_count + 1) * 2);
  }

  return score;
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const q = (searchParams.get("q") ?? "").trim();
  const artist = (searchParams.get("artist") ?? "").trim();
  const title = (searchParams.get("title") ?? "").trim();
  const durationSec = Math.max(0, Math.round(Number(searchParams.get("durationSec") ?? "0") || 0));

  const fallback = [artist, title].filter(Boolean).join(" ").trim() || q;
  if (!fallback) return NextResponse.json({ found: false, reason: "empty_query" });

  const clean = title ? cleanTitle(title) : "";
  const queries = [fallback];
  if (q && normalize(q) !== normalize(fallback)) queries.push(q);
  if (title && artist && normalize(artist).length >= 3) {
    const alt = `${title} ${artist}`;
    if (!queries.some((x) => normalize(x) === normalize(alt))) queries.push(alt);
  }
  if (clean && normalize(clean) !== normalize(title)) {
    for (const alt of [
      [artist, clean].filter(Boolean).join(" "),
      clean,
    ]) {
      const trimmed = alt.trim();
      if (trimmed && !queries.some((x) => normalize(x) === normalize(trimmed))) queries.push(trimmed);
    }
  }

  try {
    const settled = await Promise.allSettled(
      queries.map((query) => searchSoundCloudTracks(query, 20)),
    );
    const seen = new Set<number>();
    const candidates: ScTrack[] = [];
    for (const result of settled) {
      if (result.status !== "fulfilled") continue;
      for (const t of result.value) {
        if (!t.id || seen.has(t.id)) continue;
        seen.add(t.id);
        candidates.push(t);
      }
    }

    const titleVariants = [title || fallback, clean].filter(
      (v, i, arr) => Boolean(v) && arr.findIndex((x) => normalize(x) === normalize(v)) === i,
    );
    const scored = candidates
      .map((c) => ({
        track: c,
        score: Math.max(...titleVariants.map((tv) => scoreTrack(c, artist, tv, durationSec))),
      }))
      .sort((x, y) => y.score - x.score);
    const bestScore = scored.length > 0 ? scored[0].score : null;

    // Берём только достаточно релевантные совпадения и проверяем, что трек
    // реально воспроизводится (у части треков SoundCloud только DRM-транскодинги).
    const shortlist = scored.filter((x) => x.score >= 60).slice(0, 8);
    const details = await Promise.allSettled(
      shortlist.map((x) => getSoundCloudTrack(x.track.id as number)),
    );

    let picked: { track: ScTrack; score: number } | null = null;
    const rejected: Array<{ id: number; score: number; reason: string }> = [];
    for (let i = 0; i < shortlist.length; i++) {
      const detail = details[i];
      const entry = shortlist[i];
      if (detail.status !== "fulfilled") {
        rejected.push({ id: entry.track.id as number, score: entry.score, reason: "detail_error" });
        continue;
      }
      if (!isPlayableSoundCloudTrack(detail.value)) {
        rejected.push({ id: entry.track.id as number, score: entry.score, reason: "not_streamable" });
        continue;
      }
      if (!picked) picked = { track: detail.value, score: entry.score };
    }

    if (!picked) {
      return NextResponse.json({
        found: false,
        reason: scored.some((x) => x.score >= 60) ? "no_playable_match" : "no_match",
        candidates: candidates.length,
        bestScore,
        rejected: rejected.slice(0, 4),
      });
    }

    const t = picked.track;
    return NextResponse.json({
      found: true,
      id: t.id,
      title: t.title ?? "",
      user: t.user?.username ?? "",
      durationSec: Math.round(Number(t.full_duration ?? t.duration ?? 0) / 1000),
      score: picked.score,
      streamUrl: `/api/sc/playlist?id=${t.id}`,
    });
  } catch (err) {
    return NextResponse.json({
      found: false,
      reason: err instanceof Error ? err.message.slice(0, 160) : "sc_error",
    });
  }
}
