import type { Track } from "@cmp-music/player-core";
import { getSupabase, MUSIC_BUCKET } from "./supabase";

const AUDIO_CACHE_NAME = "cmp-music-audio-v1";

export function makeTrackKey(title: string, artist: string): string {
  return `${artist.trim()}::${title.trim()}`.toLowerCase();
}

export async function fetchCloudTracks(): Promise<Track[]> {
  const supabase = getSupabase();
  if (!supabase) return [];

  const { data, error } = await supabase
    .from("tracks")
    .select("*")
    .order("created_at", { ascending: false });

  if (error || !data) return [];

  return data.map((row) => ({
    id: row.id,
    title: row.title,
    artist: row.artist,
    album: row.album ?? undefined,
    durationMs: row.duration_ms ?? 0,
    audioUrl: row.audio_url,
    coverUrl: row.cover_url ?? undefined,
    lrcRaw: row.lrc_raw ?? "",
  }));
}

export async function uploadTrackToCloud(params: {
  file: File;
  title: string;
  artist: string;
  album?: string;
  durationMs: number;
  coverBlob?: Blob | null;
  lrcRaw: string;
}): Promise<Track | null> {
  const supabase = getSupabase();
  if (!supabase) return null;

  const trackKey = makeTrackKey(params.title, params.artist);
  const ext = (params.file.name.split(".").pop() || "mp3").toLowerCase().replace(/[^a-z0-9]/g, "");
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const audioPath = `audio/${stamp}.${ext || "mp3"}`;

  const audioUpload = await supabase.storage
    .from(MUSIC_BUCKET)
    .upload(audioPath, params.file, {
      contentType: params.file.type || "audio/mpeg",
      upsert: false,
    });

  if (audioUpload.error) return null;
  const audioUrl = supabase.storage.from(MUSIC_BUCKET).getPublicUrl(audioPath).data.publicUrl;

  let coverUrl: string | null = null;
  if (params.coverBlob) {
    const coverExt = params.coverBlob.type.includes("png") ? "png" : "jpg";
    const coverPath = `covers/${stamp}.${coverExt}`;
    const coverUpload = await supabase.storage
      .from(MUSIC_BUCKET)
      .upload(coverPath, params.coverBlob, {
        contentType: params.coverBlob.type || "image/jpeg",
        upsert: false,
      });
    if (!coverUpload.error) {
      coverUrl = supabase.storage.from(MUSIC_BUCKET).getPublicUrl(coverPath).data.publicUrl;
    }
  }

  const { data, error } = await supabase
    .from("tracks")
    .upsert(
      {
        track_key: trackKey,
        title: params.title,
        artist: params.artist,
        album: params.album ?? null,
        duration_ms: params.durationMs,
        audio_url: audioUrl,
        cover_url: coverUrl,
        lrc_raw: params.lrcRaw,
      },
      { onConflict: "track_key" },
    )
    .select("*")
    .single();

  if (error || !data) return null;

  return {
    id: data.id,
    title: data.title,
    artist: data.artist,
    album: data.album ?? undefined,
    durationMs: data.duration_ms ?? params.durationMs,
    audioUrl: data.audio_url,
    coverUrl: data.cover_url ?? undefined,
    lrcRaw: data.lrc_raw ?? "",
  };
}

export async function updateCloudLyrics(track: Track, lrcRaw: string): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) return;
  await supabase
    .from("tracks")
    .update({ lrc_raw: lrcRaw })
    .eq("track_key", makeTrackKey(track.title, track.artist));
}

export async function resolveCachedAudioUrl(remoteUrl: string): Promise<string> {
  if (!remoteUrl.startsWith("http") || typeof window === "undefined" || !("caches" in window)) {
    return remoteUrl;
  }
  try {
    const cache = await caches.open(AUDIO_CACHE_NAME);
    const cached = await cache.match(remoteUrl);
    if (cached) {
      return URL.createObjectURL(await cached.blob());
    }
    const res = await fetch(remoteUrl);
    if (res.ok) {
      await cache.put(remoteUrl, res.clone());
      return URL.createObjectURL(await res.blob());
    }
  } catch {
    // при ошибке кэша играем напрямую по URL
  }
  return remoteUrl;
}
export async function saveCatalogTrackToCloud(track: Track, lrcRaw: string): Promise<Track> {
  const supabase = getSupabase();
  if (!supabase) return { ...track, lrcRaw };

  const { data, error } = await supabase
    .from("tracks")
    .upsert(
      {
        track_key: makeTrackKey(track.title, track.artist),
        title: track.title,
        artist: track.artist,
        album: track.album ?? null,
        duration_ms: track.durationMs,
        audio_url: track.audioUrl,
        cover_url: track.coverUrl ?? null,
        lrc_raw: lrcRaw,
      },
      { onConflict: "track_key" },
    )
    .select("*")
    .single();

  if (error || !data) return { ...track, lrcRaw };

  return {
    id: data.id,
    title: data.title,
    artist: data.artist,
    album: data.album ?? undefined,
    durationMs: data.duration_ms ?? track.durationMs,
    audioUrl: data.audio_url,
    coverUrl: data.cover_url ?? undefined,
    lrcRaw: data.lrc_raw ?? lrcRaw,
  };
}