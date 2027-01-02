"use client";
import { DeepSearchModal } from "../components/DeepSearchModal";
import { type RepeatMode, YtmPlayerSheet } from "../components/YtmPlayerSheet";

import { useEffect, useMemo, useRef, useState } from "react";
import { parseBlob, selectCover } from "music-metadata";
import {
  findActiveLyricIndex,
  parseLrc,
  type AudioEngine,
  type Track,
} from "@cmp-music/player-core";
import { createWebAudioEngine } from "@cmp-music/player-core/src/webEngine";
import { downloadLyricsCard } from "../lib/exportCard";
import { AuthBar } from "../components/AuthBar";
import { SplashScreen } from "../components/SplashScreen";
import { GoldBackground } from "../components/GoldBackground";
import { loadYtApiWithTimeout, YouTubeFullPlayer } from "../components/YouTubeFullPlayer";
import {
  fetchCloudProfile,
  saveCloudProfile,
  uploadProfileImage,
} from "../lib/cloudProfile";
import {
  fetchCloudTracks,
  saveCatalogTrackToCloud,
  resolveCachedAudioUrl,
  updateCloudLyrics,
  uploadTrackToCloud,
} from "../lib/cloudLibrary";

interface LrcLibRecord {
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
  duration?: number | null;
}

interface SyncSnapshot {
  trackKey: string;
  title: string;
  artist: string;
  positionMs: number;
  durationMs: number;
  deviceId: string;
  deviceLabel: string;
  updatedAt: number;
}

interface ProfileData {
  name: string;
  bio: string;
  tgChannel: string;
  bannerUrl: string;
  avatarUrl: string;
  followedArtists: string[];
}

interface FriendItem {
  id: string;
  name: string;
  favoriteArtist: string;
}

const DEFAULT_PROFILE: ProfileData = {
  name: "Профиль",
  bio: "сделано с душой для своих",
  tgChannel: "",
  bannerUrl: "",
  avatarUrl: "",
  followedArtists: [],
};

function makeTrackKey(title: string, artist: string) {
  return `${artist.trim()}::${title.trim()}`.toLowerCase();
}

function formatTime(ms: number) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = String(totalSec % 60).padStart(2, "0");
  return `${min}:${sec}`;
}

function getDeviceIdentity(): { id: string; label: string } {
  const isMobile = /android|iphone|ipad|ipod/i.test(navigator.userAgent);
  const label = isMobile ? "Телефон" : "ПК";
  const saved = window.localStorage.getItem("cmp_device_id");
  if (saved) return { id: saved, label };
  const id = `${isMobile ? "mob" : "pc"}-${crypto.randomUUID().slice(0, 8)}`;
  window.localStorage.setItem("cmp_device_id", id);
  return { id, label };
}

function normalizeTgHref(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) return trimmed;
  return "https://t.me" + trimmed.replace(/^@/, "");
}

/** Аудио, которое ещё нужно «оживить»: превью iTunes, старые ссылки /api/stream и embed без метки */
function needsFullTrackResolve(audioUrl: string | undefined): boolean {
  if (!audioUrl) return true;
  if (audioUrl.startsWith("blob:")) return false;
  if (/\/api\/stream\?id=/.test(audioUrl)) return true;
  if (isDemoPreviewUrl(audioUrl)) return true;
  if (audioUrl.startsWith("embed:")) return !audioUrl.includes("#cmp_audio_v4");
  return false;
}

/**
 * Возвращает URL для проигрывания полного трека:
 * 1) SoundCloud через наш сервер (/api/sc/playlist?id=...) — полные треки без VPN;
 * 2) YouTube-embed (нужен доступ к YouTube);
 * 3) поисковый embed YouTube — последний шанс.
 */
async function resolveFullTrackAudio(
  artist: string,
  title: string,
  durationMs = 0,
): Promise<string> {
  const q = [artist, title].filter(Boolean).join(" ").trim();
  const host = "www." + "youtube.com";

  // 1) SoundCloud
  try {
    const scParams = new URLSearchParams({ q });
    if (artist) scParams.set("artist", artist);
    if (title) scParams.set("title", title);
    if (durationMs > 30_000) {
      scParams.set("durationSec", String(Math.round(durationMs / 1000)));
    }
    const scRes = await fetch("/api/sc/resolve?" + scParams.toString(), { cache: "no-store" });
    if (scRes.ok) {
      const scData = (await scRes.json()) as { found?: boolean; streamUrl?: string | null };
      if (scData.found && scData.streamUrl) return scData.streamUrl;
    }
  } catch {
    // пробуем YouTube ниже
  }

  // 2) YouTube-embed по конкретному видео
  const params = new URLSearchParams({ q });
  if (artist) params.set("artist", artist);
  if (title) params.set("title", title);
  if (durationMs > 30_000) {
    params.set("durationSec", String(Math.round(durationMs / 1000)));
  }
  try {
    const res = await fetch("/api/yt?" + params.toString(), { cache: "no-store" });
    if (res.ok) {
      const data = (await res.json()) as { videoId?: string | null };
      if (data.videoId) {
        return "embed:https://" + host + "/embed/" + data.videoId + "?autoplay=1#cmp_audio_v4";
      }
    }
  } catch {
    // запасной вариант ниже
  }
  return (
    "embed:https://" +
    host +
    "/embed?listType=search&autoplay=1&list=" +
    encodeURIComponent(q + " Topic audio")
  );
}

function isDemoPreviewUrl(url: string): boolean {
  if (!url) return false;
  return /audio-ssl\.itunes\.apple\.com|mzstatic\.com\/.*preview/i.test(url);
}

function extractYtVideoId(audioUrl: string): string | null {
  if (!audioUrl.startsWith("embed:")) return null;
  const raw = audioUrl.slice(6);
  const m = raw.match(/\/embed\/([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : null;
}

function parseExternalMusicUrl(raw: string): {
  title: string;
  artist: string;
  embedUrl: string;
} | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed.startsWith("http") ? trimmed : "https://" + trimmed);
    const host = u.hostname.replace(/^www\./, "").toLowerCase();

    if (host === "spotify.com") {
      const parts = u.pathname.split("/").filter(Boolean);
      const kind = parts.find((p) => p === "track" || p === "album" || p === "playlist");
      if (!kind) return null;
      const id = parts[parts.indexOf(kind) + 1];
      if (!id) return null;
      return {
        title: `Spotify ${kind} (${id.slice(0, 6)})`,
        artist: "Spotify",
        embedUrl: `https://spotify.com{kind}/${id}?theme=0`,
      };
    }

    if (host === "youtu.be") {
      const id = u.pathname.replace("/", "").trim();
      if (!id) return null;
      return {
        title: `YouTube (${id.slice(0, 6)})`,
        artist: "YouTube Music",
        embedUrl: `https://youtube.com{id}`,
      };
    }

    if (host === "youtube.com" || host === "youtube.com" || host === "youtube.com") {
      const v = u.searchParams.get("v");
      const list = u.searchParams.get("list");
      if (v) {
        return {
          title: `YouTube (${v.slice(0, 6)})`,
          artist: "YouTube Music",
          embedUrl: `https://youtube.com{v}`,
        };
      }
      if (list) {
        return {
          title: `Плейлист YT (${list.slice(0, 6)})`,
          artist: "YouTube Music",
          embedUrl: `https://youtube.com{list}`,
        };
      }
    }
  } catch {
    return null;
  }
  return null;
}

function readAudioDurationMs(url: string): Promise<number> {
  return new Promise((resolve) => {
    const probe = new Audio();
    probe.preload = "metadata";
    probe.onloadedmetadata = () => {
      const ms = Number.isFinite(probe.duration) ? Math.floor(probe.duration * 1000) : 180_000;
      resolve(ms > 0 ? ms : 180_000);
    };
    probe.onerror = () => resolve(180_000);
    probe.src = url;
  });
}

function normalizeLyricsInput(raw: string, durationMs: number): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/\[\d{1,2}:\d{2}/.test(trimmed)) return trimmed;

  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return "";

  const step = Math.max(2_000, Math.floor(durationMs / lines.length));
  return lines
    .map((line, i) => {
      const ms = i * step;
      const min = String(Math.floor(ms / 60_000)).padStart(2, "0");
      const sec = String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0");
      const cs = String(Math.floor((ms % 1000) / 10)).padStart(2, "0");
      return `[${min}:${sec}.${cs}]${line}`;
    })
    .join("\n");
}

async function fetchLyricsFromLrcLib(
  title: string,
  artist: string,
  durationMs: number,
  album?: string,
): Promise<string> {
  const cleanTitle = title.trim();
  const cleanArtist = artist === "Локальный трек" ? "" : artist.trim();
  const durationSec = Math.round(durationMs / 1000);

  if (cleanTitle && cleanArtist) {
    const params = new URLSearchParams({
      track_name: cleanTitle,
      artist_name: cleanArtist,
    });
    if (album) params.set("album_name", album);
    if (durationSec >= 1 && durationSec <= 3600) {
      params.set("duration", String(durationSec));
    }
    try {
      const res = await fetch("https://lrclib.net" + "/api/get?" + params.toString());
      if (res.ok) {
        const rec = (await res.json()) as LrcLibRecord;
        const found = rec.syncedLyrics || rec.plainLyrics;
        if (found) return normalizeLyricsInput(found, durationMs);
      }
    } catch {
      // переходим к поиску по ключевым словам
    }
  }

  const query = [cleanArtist, cleanTitle].filter(Boolean).join(" ").trim();
  if (!query) return "";

  try {
    const res = await fetch("https://lrclib.net" + "/api/search?q=" + encodeURIComponent(query));
    if (!res.ok) return "";
    const list = (await res.json()) as LrcLibRecord[];
    const withLyrics = list.filter((item) => item.syncedLyrics || item.plainLyrics);
    if (withLyrics.length === 0) return "";

    withLyrics.sort((a, b) => {
      const syncDiff = Number(Boolean(b.syncedLyrics)) - Number(Boolean(a.syncedLyrics));
      if (syncDiff !== 0) return syncDiff;
      const da = Math.abs((a.duration ?? durationSec) - durationSec);
      const db = Math.abs((b.duration ?? durationSec) - durationSec);
      return da - db;
    });

    const best = withLyrics[0];
    return normalizeLyricsInput(best.syncedLyrics || best.plainLyrics || "", durationMs);
  } catch {
    return "";
  }
}

export default function HomePage() {
  const engineRef = useRef<AudioEngine | null>(null);
  const deviceRef = useRef<{ id: string; label: string }>({ id: "", label: "ПК" });
  const lastPushRef = useRef<number>(0);
  const pendingResumeRef = useRef<SyncSnapshot | null>(null);
  const countedPlayKeyRef = useRef<string>("");
  const nextTrackRef = useRef<() => void>(() => {});

  const [view, setView] = useState<"home" | "player" | "artist">("home");
  const [mobileTab, setMobileTab] = useState<"home" | "library">("home");
  const [libraryTab, setLibraryTab] = useState<"recent" | "tracks" | "artists">("recent");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [shuffleOn, setShuffleOn] = useState(false);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>("off");
  type ArtistRelease = {
    collectionId: number;
    title: string;
    coverUrl: string;
    year: string;
    trackCount: number;
    kind: "album" | "ep" | "single";
  };
  const [artistTab, setArtistTab] = useState<"songs" | "album" | "ep" | "single">("songs");
  const [selectedRelease, setSelectedRelease] = useState<{
    release: ArtistRelease;
    songs: Track[];
    loading: boolean;
  } | null>(null);
  const [artistProfile, setArtistProfile] = useState<{
    id: number;
    name: string;
    genre: string;
    coverUrl: string;
    songs: Track[];
    releases: ArtistRelease[];
    loading: boolean;
  } | null>(null);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [activeTrackId, setActiveTrackId] = useState<string>("");
  const [isPlaying, setIsPlaying] = useState(false);
  const [positionMs, setPositionMs] = useState(0);
  const [volume, setVolume] = useState(0.75);
  const [ytCmd, setYtCmd] = useState<{ seq: number; type: "play" | "pause" | "seek"; posMs?: number } | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [catalogArtists, setCatalogArtists] = useState<
    Array<{ id: number; name: string; genre: string; coverUrl: string }>
  >([]);
  const [catalogSongs, setCatalogSongs] = useState<Track[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [rightTab, setRightTab] = useState<"lyrics" | "queue" | "similar" | "comments">("lyrics");
  const [similarTracks, setSimilarTracks] = useState<Track[]>([]);
  const [similarLoading, setSimilarLoading] = useState(false);
  const [comments, setComments] = useState<
    Array<{ id: string; author: string; text: string; likes: number; source: string }>
  >([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [commentsReason, setCommentsReason] = useState("");
  const [selectedIndices, setSelectedIndices] = useState<number[]>([]);
  const [editingLyrics, setEditingLyrics] = useState(false);
  const [draftLyrics, setDraftLyrics] = useState("");
  const [searchingLyrics, setSearchingLyrics] = useState(false);
  const [searchStatus, setSearchStatus] = useState("");
  const [remoteSync, setRemoteSync] = useState<SyncSnapshot | null>(null);
  const [syncNotice, setSyncNotice] = useState("");

  const [profile, setProfile] = useState<ProfileData>(DEFAULT_PROFILE);
  const [editingProfile, setEditingProfile] = useState(false);
  const [friends, setFriends] = useState<FriendItem[]>([]);
  const [addingFriend, setAddingFriend] = useState(false);
  const [addingLink, setAddingLink] = useState(false);
  const [externalUrl, setExternalUrl] = useState("");
  const [externalTitle, setExternalTitle] = useState("");
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [cmpChartEntries, setCmpChartEntries] = useState<Array<{ rank: number; title: string; artist: string; videoId?: string; coverUrl?: string; durationMs?: number }>>(() => {
    const seeds: Array<[string, string]> = [
      ["СНАЧАЛА", "Toxi$"],
      ["ЗНАК", "Toxi$ & Дора"],
      ["Гриша Сироткин", "OG Buda & Сироткин"],
      ["Рапапам", "9 Грамм"],
      ["I GOT U", "Toxi$"],
      ["ВАНЬКА-ВСТАНЬКА", "Маша Кондратенко"],
      ["Царица", "ANNA ASTI"],
      ["По барам", "ANNA ASTI"],
      ["Ягода малинка", "ХАБИБ"],
      ["Пыяла", "АИГЕЛ"],
      ["За деньги да", "INSTASAMKA"],
      ["Малиновая лада", "GAYAZOV$ BROTHER$"],
      ["Камин", "EMIN & JONY"],
      ["Комета", "JONY"],
      ["Юность", "Dabro"],
      ["Седая ночь", "Юрий Шатунов"],
      ["Кукла колдуна", "Король и Шут"],
      ["Лесник", "Король и Шут"],
      ["Группа крови", "Кино"],
      ["Звезда по имени Солнце", "Кино"],
      ["Батарейка", "Жуки"],
      ["Выхода нет", "Сплин"],
      ["Сансара", "Баста"],
      ["Медлячок", "Баста"],
      ["Любимка", "NILETTO"],
      ["Девочка с картинки", "Егор Крид"],
      ["Сердцеедка", "Егор Крид"],
      ["Незабудка", "Тима Белорусских"],
      ["Мокрые кроссы", "Тима Белорусских"],
      ["Cadillac", "MORGENSHTERN & Элджей"],
      ["Розовое вино", "Элджей & Feduk"],
      ["Холостяк", "ЛСП & Feduk & Егор Крид"],
      ["Монетка", "ЛСП"],
      ["Город под подошвой", "Oxxxymiron"],
      ["Номера", "ЛСП"],
      ["Кроссовки", "SALUKI"],
      ["Огни", "SALUKI"],
      ["Даже не думай", "OG Buda"],
      ["Бандит", "OG Buda"],
      ["Добро пожаловать", "MAYOT"],
      ["Море", "MAYOT"],
      ["Кид", "SODA LUV"],
      ["Голодный пёс", "SODA LUV"],
      ["Платина", "Платина"],
      ["Сан Ларан", "Платина"],
      ["Демоны", "Три дня дождя"],
      ["Отпускай", "Три дня дождя"],
      ["Прощание", "Три дня дождя & MONA"],
      ["Ты и я", "Xcho"],
      ["Вороны", "Xcho"],
    ];
    return seeds.map(([title, artist], i) => ({ rank: i + 1, title, artist }));
  });

  useEffect(() => {
    const syncOnAuth = () => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("online"));
    };
    fetch("/api/chart", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (Array.isArray(data?.items) && data.items.length > 0) {
          setCmpChartEntries(data.items.slice(0, 50));
        }
      })
      .catch(() => {});
    window.addEventListener("cmp:auth-changed", syncOnAuth);
    const id = window.setTimeout(syncOnAuth, 600);
    return () => {
      window.removeEventListener("cmp:auth-changed", syncOnAuth);
      window.clearTimeout(id);
    };
  }, []);
  useEffect(() => {
    const onOpen = () => setProfileModalOpen(true);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setProfileModalOpen(false);
    };
    window.addEventListener("cmp:open-profile", onOpen);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("cmp:open-profile", onOpen);
      window.removeEventListener("keydown", onKey);
    };
  }, []);
  const [friendName, setFriendName] = useState("");
  const [friendArtist, setFriendArtist] = useState("");
  const [playCounts, setPlayCounts] = useState<Record<string, number>>({});
  const [recentTracks, setRecentTracks] = useState<Track[]>([]);
  const [recommendedTracks, setRecommendedTracks] = useState<Track[]>([]);
  const [autoQueue, setAutoQueue] = useState<Track[]>([]);

  const currentTrack = useMemo(
    () => tracks.find((t) => t.id === activeTrackId) ?? tracks[0] ?? null,
    [tracks, activeTrackId],
  );
  const filteredTracks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return tracks;
    return tracks.filter(
      (t) => t.title.toLowerCase().includes(q) || t.artist.toLowerCase().includes(q),
    );
  }, [tracks, searchQuery]);

  const lyrics = useMemo(
    () => (currentTrack ? parseLrc(currentTrack.lrcRaw ?? "") : []),
    [currentTrack],
  );
  const activeLyricIdx = useMemo(
    () => findActiveLyricIndex(lyrics, positionMs),
    [lyrics, positionMs],
  );

  const totalPlays = useMemo(
    () => Object.values(playCounts).reduce((acc, n) => acc + n, 0),
    [playCounts],
  );

  const favoriteTrack = useMemo(() => {
    let best: Track | null = null;
    let bestCount = 0;
    for (const track of tracks) {
      const count = playCounts[makeTrackKey(track.title, track.artist)] ?? 0;
      if (count > bestCount) {
        best = track;
        bestCount = count;
      }
    }
    return best;
  }, [tracks, playCounts]);

  const favoriteArtist = useMemo(() => {
    const byArtist = new Map<string, number>();
    for (const track of tracks) {
      const count = playCounts[makeTrackKey(track.title, track.artist)] ?? 0;
      if (count <= 0) continue;
      byArtist.set(track.artist, (byArtist.get(track.artist) ?? 0) + count);
    }
    let best = "";
    let bestScore = 0;
    for (const [artist, score] of byArtist) {
      if (score > bestScore) {
        best = artist;
        bestScore = score;
      }
    }
    return best;
  }, [tracks, playCounts]);

  const listenAgainTracks = useMemo(() => {
    const merged: Track[] = [];
    const seen = new Set<string>();
    for (const item of [...recentTracks, ...filteredTracks]) {
      const k = makeTrackKey(item.title, item.artist);
      if (seen.has(k)) continue;
      seen.add(k);
      merged.push(item);
    }
    return merged;
  }, [recentTracks, filteredTracks]);

  const followedTracks = useMemo(() => {
    const set = new Set(profile.followedArtists.map((a) => a.toLowerCase()));
    if (set.size === 0) return filteredTracks;
    const matched = filteredTracks.filter((t) => set.has(t.artist.toLowerCase()));
    return matched.length > 0 ? matched : filteredTracks;
  }, [filteredTracks, profile.followedArtists]);

  const friendArtistTracks = useMemo(() => {
    const set = new Set(
      friends.map((f) => f.favoriteArtist.trim().toLowerCase()).filter(Boolean),
    );
    if (set.size === 0) return filteredTracks;
    const matched = filteredTracks.filter((t) => set.has(t.artist.toLowerCase()));
    return matched.length > 0 ? matched : filteredTracks;
  }, [filteredTracks, friends]);

  function pushSync(track: Track, posMs: number, force = false) {
    const now = Date.now();
    if (!force && now - lastPushRef.current < 2_000) return;
    if (!deviceRef.current.id) return;
    lastPushRef.current = now;

    void fetch("http://127.0.0.1:45821/presence", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: track.title,
        artist: track.artist,
        coverUrl: track.coverUrl ?? "",
        positionMs: posMs,
        durationMs: track.durationMs,
      }),
    }).catch(() => {
      // если локальный мост не запущен, просто игнорируем
    });

    void fetch("/api/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        trackKey: makeTrackKey(track.title, track.artist),
        title: track.title,
        artist: track.artist,
        positionMs: posMs,
        durationMs: track.durationMs,
        deviceId: deviceRef.current.id,
        deviceLabel: deviceRef.current.label,
      }),
    }).catch(() => {
      // без сети просто пропускаем
    });
  }

  useEffect(() => {
    deviceRef.current = getDeviceIdentity();
    let savedTrackKey = "";
    let savedPositionMs = 0;
    try {
      const rawTracks = window.localStorage.getItem("cmp_tracks_v1");
      if (rawTracks) {
        const parsedTracks = (JSON.parse(rawTracks) as Track[]).filter(
          (t) => t && t.title && t.audioUrl && !t.audioUrl.startsWith("blob:"),
        );
        if (parsedTracks.length > 0) {
          setTracks(parsedTracks);
        }
      }
      const rawPlayback = window.localStorage.getItem("cmp_playback_v1");
      if (rawPlayback) {
        const pb = JSON.parse(rawPlayback) as {
          trackKey?: string;
          trackId?: string;
          positionMs?: number;
          view?: "home" | "player" | "artist";
        };
        if (pb.trackKey) savedTrackKey = pb.trackKey;
        if (pb.trackId) setActiveTrackId(pb.trackId);
        if (typeof pb.positionMs === "number" && pb.positionMs > 0) {
          savedPositionMs = pb.positionMs;
          setPositionMs(pb.positionMs);
        }
        if (pb.view === "home") {
          setView("home");
        }
      }
    } catch {
      // если хранилище повреждено — стартуем с пустого состояния
    }
    try {
      const rawProfile = window.localStorage.getItem("cmp_profile_v1");
      if (rawProfile) setProfile({ ...DEFAULT_PROFILE, ...JSON.parse(rawProfile) });
      const rawFriends = window.localStorage.getItem("cmp_friends_v1");
      if (rawFriends) setFriends(JSON.parse(rawFriends));
      const rawRecent = window.localStorage.getItem("cmp_recent_v1");
      if (rawRecent) {
        const parsedRecent = (JSON.parse(rawRecent) as Track[]).filter(
          (t) => t && t.title && (!t.audioUrl || !t.audioUrl.startsWith("blob:")),
        );
        if (parsedRecent.length > 0) setRecentTracks(parsedRecent);
      }
      const rawPlays = window.localStorage.getItem("cmp_plays_v1");
      if (rawPlays) setPlayCounts(JSON.parse(rawPlays));
    } catch {
      // оставляем значения по умолчанию
    }

    const engine = createWebAudioEngine();
    engine.setVolume(volume);
    engineRef.current = engine;

    const offTime = engine.onTimeUpdate((ms) => setPositionMs(ms));
    const offEnd = engine.onEnded(() => nextTrackRef.current());
    const offError = engine.onError?.(() => {
      setIsPlaying(false);
      setSearchStatus("Не удалось воспроизвести трек. Попробуй выбрать другой.");
    });

    const poll = async () => {
      try {
        const res = await fetch("/api/sync", { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as { state: SyncSnapshot | null };
        const st = data.state;
        if (st && st.deviceId !== deviceRef.current.id) {
          setRemoteSync(st);
        } else {
          setRemoteSync(null);
        }
      } catch {
        // игнорируем временный обрыв
      }
    };

    void fetchCloudProfile().then((cloudProf) => {
      if (!cloudProf) return;
      setProfile((prev) => {
        const merged: ProfileData = {
          ...prev,
          ...(cloudProf.name !== undefined ? { name: cloudProf.name } : {}),
          ...(cloudProf.bio !== undefined ? { bio: cloudProf.bio } : {}),
          ...(cloudProf.tgChannel !== undefined ? { tgChannel: cloudProf.tgChannel } : {}),
          ...(cloudProf.avatarUrl ? { avatarUrl: cloudProf.avatarUrl } : {}),
          ...(cloudProf.bannerUrl ? { bannerUrl: cloudProf.bannerUrl } : {}),
          ...(cloudProf.followedArtists && cloudProf.followedArtists.length > 0
            ? { followedArtists: cloudProf.followedArtists }
            : {}),
        };
        window.localStorage.setItem("cmp_profile_v1", JSON.stringify(merged));
        return merged;
      });
      if (cloudProf.friends && cloudProf.friends.length > 0) {
        setFriends(cloudProf.friends);
        window.localStorage.setItem("cmp_friends_v1", JSON.stringify(cloudProf.friends));
      }
      if (cloudProf.playCounts && Object.keys(cloudProf.playCounts).length > 0) {
        setPlayCounts(cloudProf.playCounts);
        window.localStorage.setItem("cmp_plays_v1", JSON.stringify(cloudProf.playCounts));
      }
    });

    void fetchCloudTracks().then((cloudTracks) => {
      if (cloudTracks.length > 0) {
        setTracks((prev) => {
          const existing = new Set(prev.map((t) => makeTrackKey(t.title, t.artist)));
          const fresh = cloudTracks.filter((t) => !existing.has(makeTrackKey(t.title, t.artist)));
          return [...prev, ...fresh];
        });
        setActiveTrackId((cur) => {
          if (savedTrackKey) {
            const byKey = cloudTracks.find(
              (t) => makeTrackKey(t.title, t.artist) === savedTrackKey,
            );
            if (byKey) return byKey.id;
          }
          return cur || cloudTracks[0].id;
        });
        if (savedPositionMs > 0) {
          setPositionMs((cur) => (cur > 0 ? cur : savedPositionMs));
        }
      }
    });
    void poll();
    const timer = window.setInterval(() => void poll(), 3_000);

    return () => {
      offTime();
      offEnd();
      offError?.();
      window.clearInterval(timer);
    };
  }, []);

  // В Android-приложении плеером можно управлять из шторки/с экрана блокировки —
  // держим кнопку play/pause в интерфейсе синхронно с нативным состоянием.
  useEffect(() => {
    const onNativePlaying = (event: Event) => {
      const detail = (event as CustomEvent<{ playing?: boolean }>).detail;
      if (detail && typeof detail.playing === "boolean") {
        setIsPlaying(detail.playing);
      }
    };
    window.addEventListener("cmp:native-playing", onNativePlaying);
    return () => window.removeEventListener("cmp:native-playing", onNativePlaying);
  }, []);

  async function searchArtistsClient(
    queryText: string,
    signal: AbortSignal,
  ): Promise<Array<{ id: number; name: string; genre: string; coverUrl: string }>> {
    const itunesBase = "https://" + "itunes." + "apple.com" + "/search";
    const lookupBase = "https://" + "itunes." + "apple.com" + "/lookup";
    const attempts = [
      new URLSearchParams({
        term: queryText,
        media: "music",
        entity: "musicArtist",
        country: "RU",
        limit: "6",
      }),
      new URLSearchParams({
        term: queryText,
        media: "music",
        entity: "musicArtist",
        limit: "6",
      }),
    ];

    for (const params of attempts) {
      try {
        const res = await fetch(itunesBase + "?" + params.toString(), { signal });
        if (!res.ok) continue;
        const data = (await res.json()) as {
          results?: Array<{
            artistId?: number;
            artistName?: string;
            primaryGenreName?: string;
          }>;
        };
        const baseList = (data.results ?? [])
          .filter((item) => item.artistId && item.artistName)
          .map((item) => ({
            id: item.artistId!,
            name: item.artistName!.trim(),
            genre: (item.primaryGenreName ?? "Исполнитель").trim(),
            coverUrl: "",
          }));
        if (baseList.length === 0) continue;

        const withCovers = await Promise.all(
          baseList.map(async (artist) => {
            try {
              const lp = new URLSearchParams({
                id: String(artist.id),
                entity: "album",
                limit: "1",
              });
              const lr = await fetch(lookupBase + "?" + lp.toString(), { signal });
              if (!lr.ok) return artist;
              const ld = (await lr.json()) as {
                results?: Array<{ artworkUrl100?: string }>;
              };
              const art = ld.results?.find((r) => r.artworkUrl100)?.artworkUrl100 ?? "";
              return {
                ...artist,
                coverUrl: art ? art.replace("100x100bb", "300x300bb") : "",
              };
            } catch {
              return artist;
            }
          }),
        );
        return withCovers;
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") throw err;
      }
    }
    return [];
  }

  async function searchSongsClient(queryText: string, signal: AbortSignal): Promise<Track[]> {
    const itunesBase = "https://" + "itunes." + "apple.com" + "/search";
    const params = new URLSearchParams({
      term: queryText,
      media: "music",
      entity: "song",
      country: "RU",
      limit: "6",
    });
    try {
      const res = await fetch(itunesBase + "?" + params.toString(), { signal });
      if (!res.ok) return [];
      const data = (await res.json()) as {
        results?: Array<{
          trackId?: number;
          trackName?: string;
          artistName?: string;
          collectionName?: string;
          trackTimeMillis?: number;
          previewUrl?: string;
          artworkUrl100?: string;
        }>;
      };
      return (data.results ?? [])
        .filter((item) => item.trackName && item.artistName && item.previewUrl)
        .map((item) => ({
          id: "srch-" + String(item.trackId ?? Math.random()),
          title: item.trackName!.trim(),
          artist: item.artistName!.trim(),
          album: (item.collectionName ?? "").trim(),
          durationMs: item.trackTimeMillis ?? 30_000,
          audioUrl: item.previewUrl!,
          coverUrl: (item.artworkUrl100 ?? "").replace("100x100bb", "600x600bb"),
        }));
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") throw err;
      return [];
    }
  }

  useEffect(() => {
    const q = searchQuery.trim();
    if (q.length < 2) {
      setCatalogArtists([]);
      setCatalogSongs([]);
      setCatalogLoading(false);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setCatalogLoading(true);
      try {
        const [artists, songs] = await Promise.all([
          searchArtistsClient(q, controller.signal),
          searchSongsClient(q, controller.signal),
        ]);
        setCatalogArtists(artists.slice(0, 4));
        setCatalogSongs(songs);
      } catch {
        // отменённый запрос
      } finally {
        setCatalogLoading(false);
      }
    }, 280);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [searchQuery]);

  /**
   * Быстрое воспроизведение из чарта / подборок: идём тем же путём, что и
   * обычный трек — SoundCloud в приоритете, YouTube-embed только фолбэк.
   * Раньше тут сразу дёргался /api/yt, и в РФ без VPN трек молчал.
   */
  async function playQuickEntry(
    title: string,
    artist: string,
    knownVideoId?: string,
    coverUrl?: string,
    durationMs?: number,
  ) {
    const key = makeTrackKey(title, artist);
    const local = tracks.find((t) => makeTrackKey(t.title, t.artist) === key);
    if (local) {
      await playArtistSong(local);
      return;
    }
    const vid = knownVideoId && /^[a-zA-Z0-9_-]{11}$/.test(knownVideoId) ? knownVideoId : "";
    const onlineTrack: Track = {
      id: vid ? `yt-${vid}` : `chart-${Date.now()}`,
      title,
      artist,
      coverUrl,
      durationMs: typeof durationMs === "number" && durationMs > 0 ? durationMs : 240_000,
      audioUrl: "",
      lrcRaw: "",
    };
    await playArtistSong(onlineTrack);
  }

  async function playArtistSong(song: Track) {
    setSearchStatus("");
    setEditingLyrics(false);
    setSheetOpen(true);
    setPositionMs(0);
    setIsPlaying(false);
    await engineRef.current?.pause();

    const key = makeTrackKey(song.title, song.artist);
    setTracks((prev) => {
      if (prev.some((t) => makeTrackKey(t.title, t.artist) === key)) return prev;
      return [song, ...prev];
    });
    setActiveTrackId(song.id);

    const needFullResolve = needsFullTrackResolve(song.audioUrl);

    const [foundLrc, fullAudioUrl] = await Promise.all([
      song.lrcRaw
        ? Promise.resolve(song.lrcRaw)
        : fetchLyricsFromLrcLib(song.title, song.artist, song.durationMs, song.album),
      needFullResolve
        ? resolveFullTrackAudio(song.artist, song.title, song.durationMs)
        : Promise.resolve(""),
    ]);

    const resolvedTrack: Track = {
      ...song,
      audioUrl: fullAudioUrl || song.audioUrl,
      lrcRaw: foundLrc || song.lrcRaw || "",
    };

    const saved = await saveCatalogTrackToCloud(resolvedTrack, resolvedTrack.lrcRaw ?? "");
    setTracks((prev) =>
      prev.map((t) => (makeTrackKey(t.title, t.artist) === key ? { ...saved, audioUrl: resolvedTrack.audioUrl } : t)),
    );
    setRecentTracks((prev) => {
      const next = [
        saved,
        ...prev.filter((t) => makeTrackKey(t.title, t.artist) !== key),
      ].slice(0, 15);
      try {
        window.localStorage.setItem("cmp_recent_v1", JSON.stringify(next));
      } catch {
        // пропускаем при переполнении хранилища
      }
      return next;
    });

    setActiveTrackId(saved.id);
    const parsed = parseLrc(saved.lrcRaw ?? "");
    setSelectedIndices(parsed.slice(0, 4).map((_, i) => i));

    if (saved.audioUrl.startsWith("embed:")) {
      setIsPlaying(true);
      setYtCmd({ seq: Date.now(), type: "play" });
      pushSync(saved, 0, true);
    } else if (saved.audioUrl && !isDemoPreviewUrl(saved.audioUrl) && engineRef.current) {
      const playableUrl = await resolveCachedAudioUrl(saved.audioUrl);
      try {
        await engineRef.current.load({ ...saved, audioUrl: playableUrl }, true);
        setIsPlaying(true);
        setSearchStatus("");
        pushSync(saved, 0, true);
      } catch {
        setIsPlaying(false);
        setSearchStatus("Не удалось запустить трек. Попробуй ещё раз или выбери другой.");
      }
    }
  }

  /** Старые ссылки /api/stream или превью перерезолвим в актуальный поток и обновим трек */
  async function resolveLegacyTrack(track: Track): Promise<Track> {
    if (!track.audioUrl || !(/\/api\/stream\?id=/.test(track.audioUrl) || isDemoPreviewUrl(track.audioUrl))) {
      return track;
    }
    const resolvedUrl = await resolveFullTrackAudio(track.artist, track.title, track.durationMs);
    if (!resolvedUrl || resolvedUrl === track.audioUrl) return track;
    const updated: Track = { ...track, audioUrl: resolvedUrl };
    setTracks((prev) =>
      prev.map((t) => (t.id === track.id ? { ...t, audioUrl: resolvedUrl } : t)),
    );
    setRecentTracks((prev) => {
      const next = prev.map((t) => (t.id === track.id ? { ...t, audioUrl: resolvedUrl } : t));
      try {
        window.localStorage.setItem("cmp_recent_v1", JSON.stringify(next));
      } catch {
        // пропускаем при переполнении хранилища
      }
      return next;
    });
    if (!resolvedUrl.startsWith("embed:")) {
      void saveCatalogTrackToCloud(updated, updated.lrcRaw ?? "");
    }
    return updated;
  }

  async function openArtistRelease(release: ArtistRelease) {
    setSelectedRelease({ release, songs: [], loading: true });
    const lookupBase = "https://" + "itunes." + "apple.com" + "/lookup";
    const params = new URLSearchParams({
      id: String(release.collectionId),
      entity: "song",
      country: "RU",
    });

    try {
      const res = await fetch(lookupBase + "?" + params.toString());
      if (!res.ok) {
        setSelectedRelease({ release, songs: [], loading: false });
        return;
      }
      const data = (await res.json()) as {
        results?: Array<{
          wrapperType?: string;
          trackId?: number;
          trackName?: string;
          artistName?: string;
          collectionName?: string;
          trackTimeMillis?: number;
          previewUrl?: string;
          artworkUrl100?: string;
        }>;
      };
      const songs: Track[] = (data.results ?? [])
        .filter((item) => item.wrapperType === "track" && item.trackName && item.previewUrl)
        .map((item) => ({
          id: "rel-" + String(item.trackId ?? Math.random()),
          title: item.trackName!.trim(),
          artist: (item.artistName ?? artistProfile?.name ?? "").trim(),
          album: (item.collectionName ?? release.title).trim(),
          durationMs: item.trackTimeMillis ?? 30_000,
          audioUrl: item.previewUrl!,
          coverUrl:
            (item.artworkUrl100 ?? "").replace("100x100bb", "600x600bb") || release.coverUrl,
        }));
      setSelectedRelease({ release, songs, loading: false });
    } catch {
      setSelectedRelease({ release, songs: [], loading: false });
    }
  }

  async function openFollowedArtist(name: string) {
    setMobileTab("home");
    try {
      const found = await searchArtistsClient(name, new AbortController().signal);
      const match =
        found.find((a) => a.name.trim().toLowerCase() === name.trim().toLowerCase()) ?? found[0];
      if (match) {
        await pickCatalogArtist(match);
        return;
      }
    } catch {
      // ниже — запасной вариант через поиск
    }
    setView("home");
    setSearchQuery(name);
    setShowSuggestions(true);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function pickCatalogArtist(artist: {
    id: number;
    name: string;
    genre: string;
    coverUrl: string;
  }) {
    setShowSuggestions(false);
    setSearchQuery("");
    setCatalogArtists([]);
    setArtistTab("songs");
    setSelectedRelease(null);
    setArtistProfile({
      ...artist,
      songs: [],
      releases: [],
      loading: true,
    });
    setView("artist");

    const lookupBase = "https://" + "itunes." + "apple.com" + "/lookup";
    const songParams = new URLSearchParams({
      id: String(artist.id),
      entity: "song",
      country: "RU",
      limit: "30",
    });
    const albumParams = new URLSearchParams({
      id: String(artist.id),
      entity: "album",
      country: "RU",
      limit: "50",
    });

    try {
      const [songRes, albumRes] = await Promise.all([
        fetch(lookupBase + "?" + songParams.toString()),
        fetch(lookupBase + "?" + albumParams.toString()),
      ]);

      const songData = songRes.ok
        ? ((await songRes.json()) as {
            results?: Array<{
              wrapperType?: string;
              trackId?: number;
              trackName?: string;
              artistName?: string;
              collectionName?: string;
              trackTimeMillis?: number;
              previewUrl?: string;
              artworkUrl100?: string;
            }>;
          })
        : null;

      const albumData = albumRes.ok
        ? ((await albumRes.json()) as {
            results?: Array<{
              wrapperType?: string;
              collectionId?: number;
              collectionName?: string;
              artworkUrl100?: string;
              releaseDate?: string;
              trackCount?: number;
            }>;
          })
        : null;

      const targetName = artist.name.trim().toLowerCase();
      const rawSongs: Track[] = (songData?.results ?? [])
        .filter((item) => item.wrapperType === "track" && item.trackName && item.previewUrl)
        .map((item) => ({
          id: "cat-" + String(item.trackId ?? Math.random()),
          title: item.trackName!.trim(),
          artist: (item.artistName ?? artist.name).trim(),
          album: (item.collectionName ?? "").trim(),
          durationMs: item.trackTimeMillis ?? 30_000,
          audioUrl: item.previewUrl!,
          coverUrl: (item.artworkUrl100 ?? "").replace("100x100bb", "600x600bb"),
        }));

      const songs = [...rawSongs].sort((a, b) => {
        const aPrimary = a.artist.toLowerCase().startsWith(targetName) ? 1 : 0;
        const bPrimary = b.artist.toLowerCase().startsWith(targetName) ? 1 : 0;
        return bPrimary - aPrimary;
      });

      const releases: ArtistRelease[] = (albumData?.results ?? [])
        .filter((item) => item.wrapperType === "collection" && item.collectionId && item.collectionName)
        .map((item) => {
          const rawTitle = item.collectionName!.trim();
          const count = item.trackCount ?? 1;
          const isEp = /\s-\s*EP$/i.test(rawTitle) || (count >= 4 && count <= 6);
          const isSingle = /\s-\s*Single$/i.test(rawTitle) || (!isEp && count <= 3);
          const kind: "album" | "ep" | "single" = isEp
            ? "ep"
            : isSingle
              ? "single"
              : "album";
          return {
            collectionId: item.collectionId!,
            title: rawTitle.replace(/\s-\s*(Single|EP)$/i, ""),
            coverUrl: (item.artworkUrl100 ?? "").replace("100x100bb", "600x600bb"),
            year: (item.releaseDate ?? "").slice(0, 4),
            trackCount: count,
            kind,
          };
        })
        .sort((a, b) => Number(b.year || 0) - Number(a.year || 0));

      setArtistProfile({
        ...artist,
        coverUrl: artist.coverUrl || songs[0]?.coverUrl || releases[0]?.coverUrl || "",
        songs,
        releases,
        loading: false,
      });
    } catch {
      setArtistProfile((prev) => (prev ? { ...prev, loading: false } : null));
    }
  }
  function updateProfile(next: ProfileData) {
    setProfile(next);
    window.localStorage.setItem("cmp_profile_v1", JSON.stringify(next));
    void saveCloudProfile({
      name: next.name,
      bio: next.bio,
      tgChannel: next.tgChannel,
      avatarUrl: next.avatarUrl,
      bannerUrl: next.bannerUrl,
      followedArtists: next.followedArtists,
    });
  }

  function toggleFollowArtist(artist: string) {
    if (!artist || artist === "Локальный трек") return;
    const exists = profile.followedArtists.some(
      (a) => a.toLowerCase() === artist.toLowerCase(),
    );
    const nextList = exists
      ? profile.followedArtists.filter((a) => a.toLowerCase() !== artist.toLowerCase())
      : [...profile.followedArtists, artist];
    updateProfile({ ...profile, followedArtists: nextList });
  }

  function handleAvatarUpload(file: File | null) {
    if (!file) return;
    void uploadProfileImage(file, "avatar").then((publicUrl) => {
      if (publicUrl) {
        updateProfile({ ...profile, avatarUrl: publicUrl });
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") {
          updateProfile({ ...profile, avatarUrl: reader.result });
        }
      };
      reader.readAsDataURL(file);
    });
  }

  function handleAddExternalLink() {
    const parsed = parseExternalMusicUrl(externalUrl);
    if (!parsed) {
      setSyncNotice("Вставь ссылку на трек/плейлист Spotify или YouTube / YouTube Music.");
      return;
    }
    const newTrack: Track = {
      id: "ext-" + crypto.randomUUID(),
      title: externalTitle.trim() || parsed.title,
      artist: parsed.artist,
      durationMs: 180_000,
      audioUrl: "embed:" + parsed.embedUrl,
      lrcRaw: "",
    };
    setTracks((prev) => [newTrack, ...prev]);
    setActiveTrackId(newTrack.id);
    setView("player");
    setExternalUrl("");
    setExternalTitle("");
    setAddingLink(false);
    setSyncNotice("");
  }

  function handleBannerUpload(file: File | null) {
    if (!file) return;
    void uploadProfileImage(file, "banner").then((publicUrl) => {
      if (publicUrl) {
        updateProfile({ ...profile, bannerUrl: publicUrl });
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") {
          updateProfile({ ...profile, bannerUrl: reader.result });
        }
      };
      reader.readAsDataURL(file);
    });
  }

  function handleAddFriend() {
    const cleanName = friendName.trim();
    if (!cleanName) return;
    const next: FriendItem[] = [
      ...friends,
      {
        id: crypto.randomUUID(),
        name: cleanName,
        favoriteArtist: friendArtist.trim(),
      },
    ];
    setFriends(next);
    window.localStorage.setItem("cmp_friends_v1", JSON.stringify(next));
    void saveCloudProfile({ friends: next });
    setFriendName("");
    setFriendArtist("");
    setAddingFriend(false);
  }

  async function selectTrack(track: Track, startAtMs = 0, openPlayer = false) {
    setActiveTrackId(track.id);
    setPositionMs(startAtMs);
    setEditingLyrics(false);
    setSearchStatus("");
    if (openPlayer) setView("player");

    const parsed = parseLrc(track.lrcRaw ?? "");
    setSelectedIndices(parsed.slice(0, 4).map((_, i) => i));

    countedPlayKeyRef.current = "";
    if (!track.audioUrl || !track.audioUrl.startsWith("blob:")) {
      const recentKey = makeTrackKey(track.title, track.artist);
      setRecentTracks((prev) => {
        const next = [
          track,
          ...prev.filter((t) => makeTrackKey(t.title, t.artist) !== recentKey),
        ].slice(0, 15);
        try {
          window.localStorage.setItem("cmp_recent_v1", JSON.stringify(next));
        } catch {
          // пропускаем при переполнении хранилища
        }
        return next;
      });
    }

    pushSync(track, startAtMs, true);

    let playableTrack = track;
    if (
      track.audioUrl &&
      (/\/api\/stream\?id=/.test(track.audioUrl) || isDemoPreviewUrl(track.audioUrl))
    ) {
      setSearchStatus("Ищу трек на сервере…");
      playableTrack = await resolveLegacyTrack(track);
      setSearchStatus("");
    }

    if (
      playableTrack.audioUrl &&
      !playableTrack.audioUrl.startsWith("embed:") &&
      !isDemoPreviewUrl(playableTrack.audioUrl) &&
      engineRef.current
    ) {
      const playableUrl = await resolveCachedAudioUrl(playableTrack.audioUrl);
      try {
        await engineRef.current.load({ ...playableTrack, audioUrl: playableUrl }, true);
        if (startAtMs > 0) {
          await engineRef.current.seek(startAtMs);
        }
        setIsPlaying(true);
        pushSync(playableTrack, startAtMs, true);
      } catch {
        setIsPlaying(false);
        setSearchStatus("Не удалось запустить трек. Попробуй ещё раз или выбери другой.");
      }
    } else {
      setIsPlaying(false);
    }
  }

  async function handleResumeFromOtherDevice() {
    if (!remoteSync) return;
    const match = tracks.find(
      (t) => makeTrackKey(t.title, t.artist) === remoteSync.trackKey,
    );
    if (match) {
      setSyncNotice("");
      await selectTrack(match, remoteSync.positionMs, true);
      setRemoteSync(null);
    } else {
        const cleanArtist = (remoteSync.artist || "").replace(/[&+,]/g, " ").replace(/\s+/g, " ").trim();
    const cleanTitle = (remoteSync.title || "").trim();
    const queries = Array.from(
      new Set(
        [
          [cleanArtist, cleanTitle].filter(Boolean).join(" ").trim(),
          cleanTitle,
          [remoteSync.title, remoteSync.artist].filter(Boolean).join(" ").trim(),
        ].filter(Boolean),
      ),
    );
    let lastReason = "empty-query";
    if (queries.length > 0) {
      setSyncNotice(`Ищу «${remoteSync.title}» онлайн...`);
      for (const q of queries) {
        try {
          const res = await fetch("/api/yt?q=" + encodeURIComponent(q), { cache: "no-store" });
          if (!res.ok) {
            lastReason = "http-" + res.status;
            continue;
          }
          const data = await res.json();
          const list = Array.isArray(data)
            ? data
            : Array.isArray(data?.items)
              ? data.items
              : Array.isArray(data?.results)
                ? data.results
                : [];
          const first = list[0] ?? data;
          const rawId = String(first?.videoId || first?.id || "");
          const vid = /^[a-zA-Z0-9_-]{11}$/.test(rawId)
            ? rawId
            : (String(first?.url || first?.embedUrl || "").match(/(?:v=|\/embed\/|youtu\.be\/)([a-zA-Z0-9_-]{11})/)?.[1] ?? "");
          if (!vid) {
            lastReason = "no-videoId";
            continue;
          }
          const onlineTrack = {
            ...(tracks[0] ?? {}),
            id: `yt-${vid}`,
            title: remoteSync.title,
            artist: remoteSync.artist || String(first?.author || first?.channel || ""),
            audioUrl: `embed:https://www.youtube.com/embed/${vid}`,
          };
          setTracks((prev) =>
            prev.some((t) => makeTrackKey(t.title, t.artist) === remoteSync.trackKey)
              ? prev
              : [onlineTrack, ...prev],
          );
          setSyncNotice("");
          await selectTrack(onlineTrack, remoteSync.positionMs, true);
          setRemoteSync(null);
          return;
        } catch (err) {
          lastReason = err instanceof Error ? err.message : "fetch-error";
        }
      }
    }
    pendingResumeRef.current = remoteSync;
    setSyncNotice(`Не удалось автозапустить «${remoteSync.title}» (${lastReason}).`);
  }
  }

  nextTrackRef.current = () => {
    if (repeatMode === "one" && currentTrack) {
      if (extractYtVideoId(currentTrack.audioUrl)) {
        setYtCmd({ seq: Date.now(), type: "seek", posMs: 0 });
        setYtCmd({ seq: Date.now() + 1, type: "play" });
      } else {
        void engineRef.current?.seek(0);
        void engineRef.current?.play();
      }
      setPositionMs(0);
      return;
    }
    stepTrack(1);
  };

  function stepTrack(delta: number) {
    if (!currentTrack || queueTracks.length <= 1) return;
    const curKey = makeTrackKey(currentTrack.title, currentTrack.artist);
    const idx = queueTracks.findIndex((t) => makeTrackKey(t.title, t.artist) === curKey);
    if (shuffleOn && delta > 0 && queueTracks.length > 2) {
      let randIdx = idx;
      while (randIdx === idx) {
        randIdx = Math.floor(Math.random() * queueTracks.length);
      }
      const picked = queueTracks[randIdx];
      if (picked) void playArtistSong(picked);
      return;
    }
    const rawNext = (idx >= 0 ? idx : 0) + delta;
    if (repeatMode === "off" && delta > 0 && rawNext >= queueTracks.length) {
      setIsPlaying(false);
      return;
    }
    const nextIdx = (rawNext + queueTracks.length) % queueTracks.length;
    const next = queueTracks[nextIdx];
    if (next) void playArtistSong(next);
  }

  async function runLyricsLookup(track: Track) {
    setSearchingLyrics(true);
    setSearchStatus("Ищу текст в LRCLIB...");
    const found = await fetchLyricsFromLrcLib(
      track.title,
      track.artist,
      track.durationMs,
      track.album,
    );
    setSearchingLyrics(false);

    if (!found) {
      setSearchStatus("В LRCLIB текст не нашёлся — можно вставить вручную");
      return;
    }

    setTracks((prev) =>
      prev.map((t) => (t.id === track.id ? { ...t, lrcRaw: found } : t)),
    );
    const parsed = parseLrc(found);
    setSelectedIndices(parsed.slice(0, 4).map((_, i) => i));
    setSearchStatus("Текст загружен");
    void updateCloudLyrics(track, found);
  }

  async function togglePlay() {
    if (!currentTrack?.audioUrl) return;
    if (extractYtVideoId(currentTrack.audioUrl)) {
      const nextType = isPlaying ? "pause" : "play";
      setYtCmd({ seq: Date.now(), type: nextType });
      setIsPlaying(!isPlaying);
      pushSync(currentTrack, positionMs, true);
      return;
    }
    if (!engineRef.current) return;
    if (isPlaying) {
      await engineRef.current.pause();
      setIsPlaying(false);
      pushSync(currentTrack, positionMs, true);
    } else {
      try {
        await engineRef.current.play();
      } catch {
        try {
          const fresh = await resolveLegacyTrack(currentTrack);
          if (fresh.audioUrl.startsWith("embed:")) {
            setIsPlaying(false);
            setSearchStatus("Трек не нашёлся на сервере — попробуй выбрать другой");
            return;
          }
          const playableUrl = await resolveCachedAudioUrl(fresh.audioUrl);
          await engineRef.current.load({ ...fresh, audioUrl: playableUrl }, true);
          if (positionMs > 0) {
            await engineRef.current.seek(positionMs);
          }
        } catch {
          setIsPlaying(false);
          setSearchStatus("Не удалось запустить трек. Попробуй ещё раз или выбери другой.");
          return;
        }
      }
      setIsPlaying(true);
      pushSync(currentTrack, positionMs, true);
    }
  }

  async function handleLocalFiles(files: FileList | null) {
    if (!files?.length) return;
    const allFiles = Array.from(files);
    const lrcByBase = new Map<string, string>();

    for (const file of allFiles) {
      if (file.name.toLowerCase().endsWith(".lrc")) {
        const base = file.name.replace(/\.[^.]+$/, "").toLowerCase();
        lrcByBase.set(base, await file.text());
      }
    }

    const audioFiles = allFiles.filter((f) => !f.name.toLowerCase().endsWith(".lrc"));
    if (audioFiles.length === 0) return;

    const added: Track[] = await Promise.all(
      audioFiles.map(async (file) => {
        const cleanName = file.name.replace(/\.[^.]+$/, "");
        const [fallbackArtist, fallbackTitle] = cleanName.includes(" - ")
          ? cleanName.split(" - ")
          : ["Локальный трек", cleanName];

        let title = fallbackTitle.trim();
        let artist = fallbackArtist.trim();
        let album: string | undefined;
        let coverUrl: string | undefined;
        let coverBlob: Blob | null = null;
        let tagDurationMs = 0;

        try {
          const meta = await parseBlob(file);
          if (meta.common.title?.trim()) title = meta.common.title.trim();
          if (meta.common.artist?.trim()) artist = meta.common.artist.trim();
          if (meta.common.album?.trim()) album = meta.common.album.trim();
          if (meta.format.duration) tagDurationMs = Math.floor(meta.format.duration * 1000);

          const picture = selectCover(meta.common.picture);
          if (picture) {
            const bytes = new Uint8Array(picture.data);
            coverBlob = new Blob([bytes], { type: picture.format });
            coverUrl = URL.createObjectURL(coverBlob);
          }
        } catch {
          // оставляем имя файла
        }

        const audioUrl = URL.createObjectURL(file);
        const durationMs = tagDurationMs > 0 ? tagDurationMs : await readAudioDurationMs(audioUrl);

        const lrcRaw = lrcByBase.get(cleanName.toLowerCase()) ?? "";
        const uploaded = await uploadTrackToCloud({
          file,
          title,
          artist,
          album,
          durationMs,
          coverBlob,
          lrcRaw,
        });
        if (uploaded) return uploaded;

        return {
          id: crypto.randomUUID(),
          title,
          artist,
          album,
          durationMs,
          audioUrl,
          coverUrl,
          lrcRaw,
        };
      }),
    );

    setTracks((prev) => [...added, ...prev]);

    const pending = pendingResumeRef.current;
    const matchedAdded = pending
      ? added.find((t) => makeTrackKey(t.title, t.artist) === pending.trackKey)
      : undefined;

    if (pending && matchedAdded) {
      pendingResumeRef.current = null;
      setRemoteSync(null);
      setSyncNotice("");
      await selectTrack(matchedAdded, pending.positionMs, true);
      if (!matchedAdded.lrcRaw) await runLyricsLookup(matchedAdded);
      return;
    }

    await selectTrack(added[0], 0, false);
    if (!added[0].lrcRaw) {
      await runLyricsLookup(added[0]);
    }
  }

  useEffect(() => {
    if (rightTab !== "similar" || !currentTrack) return;
    let cancelled = false;
    setSimilarLoading(true);
    const itunesBase = "https://" + "itunes." + "apple.com" + "/search";
    const params = new URLSearchParams({
      term: currentTrack.artist,
      media: "music",
      entity: "song",
      country: "RU",
      limit: "12",
    });

    void fetch(itunesBase + "?" + params.toString())
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            results?: Array<{
              trackId?: number;
              trackName?: string;
              artistName?: string;
              collectionName?: string;
              trackTimeMillis?: number;
              previewUrl?: string;
              artworkUrl100?: string;
            }>;
          } | null,
        ) => {
          if (cancelled) return;
          const curKey = makeTrackKey(currentTrack.title, currentTrack.artist);
          const list: Track[] = (data?.results ?? [])
            .filter((item) => item.trackName && item.artistName && item.previewUrl)
            .map((item) => ({
              id: "sim-" + String(item.trackId ?? Math.random()),
              title: item.trackName!.trim(),
              artist: item.artistName!.trim(),
              album: (item.collectionName ?? "").trim(),
              durationMs: item.trackTimeMillis ?? 30_000,
              audioUrl: item.previewUrl!,
              coverUrl: (item.artworkUrl100 ?? "").replace("100x100bb", "600x600bb"),
            }))
            .filter((t) => makeTrackKey(t.title, t.artist) !== curKey);
          setSimilarTracks(list);
        },
      )
      .catch(() => {
        if (!cancelled) setSimilarTracks([]);
      })
      .finally(() => {
        if (!cancelled) setSimilarLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [rightTab, currentTrack?.id]);

  useEffect(() => {
    if (rightTab !== "comments" || !currentTrack) return;
    let cancelled = false;
    setCommentsLoading(true);
    setCommentsReason("");

    void (async () => {
      try {
        let vid = extractYtVideoId(currentTrack.audioUrl);
        if (!vid) {
          const q = [currentTrack.artist, currentTrack.title, "audio"].filter(Boolean).join(" ");
          const ytRes = await fetch("/api/yt?q=" + encodeURIComponent(q), { cache: "no-store" });
          if (ytRes.ok) {
            const ytData = (await ytRes.json()) as { videoId?: string | null };
            vid = ytData.videoId ?? null;
          }
        }
        if (!vid) {
          if (!cancelled) {
            setComments([]);
            setCommentsReason("no_video");
          }
          return;
        }
        const res = await fetch("/api/comments?videoId=" + encodeURIComponent(vid), {
          cache: "no-store",
        });
        if (!res.ok) {
          if (!cancelled) {
            setComments([]);
            setCommentsReason("api_error");
          }
          return;
        }
        const data = (await res.json()) as {
          comments?: Array<{ id: string; author: string; text: string; likes: number; source: string }>;
          reason?: string;
        };
        if (!cancelled) {
          setComments(data.comments ?? []);
          setCommentsReason(data.reason ?? "");
        }
      } catch {
        if (!cancelled) {
          setComments([]);
          setCommentsReason("network");
        }
      } finally {
        if (!cancelled) setCommentsLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [rightTab, currentTrack?.id, currentTrack?.audioUrl]);

  const recSeedArtist = useMemo(() => {
    const raw =
      favoriteArtist ||
      currentTrack?.artist ||
      profile.followedArtists[0] ||
      recentTracks[0]?.artist ||
      "";
    if (!raw || raw === "Локальный трек" || raw === "Spotify" || raw === "YouTube Music") {
      return "";
    }
    return raw.split(/[,&]|feat\.|ft\./i)[0].trim();
  }, [favoriteArtist, currentTrack?.artist, profile.followedArtists, recentTracks]);

  useEffect(() => {
    if (!recSeedArtist) {
      setRecommendedTracks([]);
      return;
    }

    let cancelled = false;
    const itunesBase = "https://" + "itunes." + "apple.com" + "/search";

    void (async () => {
      try {
        const seedLow = recSeedArtist.toLowerCase();
        const artistParams = new URLSearchParams({
          term: recSeedArtist,
          media: "music",
          entity: "musicArtist",
          country: "RU",
          limit: "3",
        });
        const artistRes = await fetch(itunesBase + "?" + artistParams.toString());
        const artistData = artistRes.ok
          ? ((await artistRes.json()) as {
              results?: Array<{ artistName?: string; primaryGenreName?: string }>;
            })
          : null;

        const genre =
          artistData?.results?.find((r) => r.primaryGenreName)?.primaryGenreName?.trim() ||
          "Hip-Hop/Rap";

        const isCyrillicScene = /[а-яё]/i.test(
          [currentTrack?.title ?? "", ...recentTracks.slice(0, 4).map((t) => t.title)].join(" "),
        );
        const searchTerm = isCyrillicScene ? `${genre} русский` : genre;

        const songParams = new URLSearchParams({
          term: searchTerm,
          media: "music",
          entity: "song",
          country: "RU",
          limit: "40",
        });
        const songRes = await fetch(itunesBase + "?" + songParams.toString());
        if (!songRes.ok || cancelled) return;

        const songData = (await songRes.json()) as {
          results?: Array<{
            trackId?: number;
            trackName?: string;
            artistName?: string;
            collectionName?: string;
            trackTimeMillis?: number;
            previewUrl?: string;
            artworkUrl100?: string;
          }>;
        };

        const seenTracks = new Set<string>();
        const seenArtists = new Set<string>();
        const picked: Track[] = [];

        for (const item of songData.results ?? []) {
          if (!item.trackName || !item.artistName || !item.previewUrl) continue;
          const mainArtist = item.artistName.split(/[,&]|feat\.|ft\./i)[0].trim();
          const mainLow = mainArtist.toLowerCase();
          if (
            mainLow === seedLow ||
            item.artistName.toLowerCase().includes(seedLow) ||
            seenArtists.has(mainLow)
          ) {
            continue;
          }

          const t: Track = {
            id: "rec-" + String(item.trackId ?? Math.random()),
            title: item.trackName.trim(),
            artist: item.artistName.trim(),
            album: (item.collectionName ?? "").trim(),
            durationMs: item.trackTimeMillis ?? 30_000,
            audioUrl: item.previewUrl,
            coverUrl: (item.artworkUrl100 ?? "").replace("100x100bb", "600x600bb"),
          };
          const k = makeTrackKey(t.title, t.artist);
          if (seenTracks.has(k)) continue;

          seenTracks.add(k);
          seenArtists.add(mainLow);
          picked.push(t);
          if (picked.length >= 5) break;
        }

        if (!cancelled) {
          setRecommendedTracks(picked);
        }
      } catch {
        if (!cancelled) setRecommendedTracks([]);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [recSeedArtist, currentTrack?.id]);

  const queueTracks = useMemo(() => {
    const out: Track[] = [];
    const seen = new Set<string>();
    for (const item of [...filteredTracks, ...autoQueue]) {
      const k = makeTrackKey(item.title, item.artist);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(item);
    }
    return out;
  }, [filteredTracks, autoQueue]);

  useEffect(() => {
    if (!currentTrack) return;
    const mainArtist = currentTrack.artist.split(/[,&]|feat\.|ft\./i)[0].trim();
    if (!mainArtist || mainArtist === "Локальный трек") return;

    let cancelled = false;
    const itunesBase = "https://" + "itunes." + "apple.com" + "/search";

    void (async () => {
      try {
        const artistParams = new URLSearchParams({
          term: mainArtist,
          media: "music",
          entity: "musicArtist",
          country: "RU",
          limit: "2",
        });
        const artistRes = await fetch(itunesBase + "?" + artistParams.toString());
        const artistData = artistRes.ok
          ? ((await artistRes.json()) as {
              results?: Array<{ primaryGenreName?: string }>;
            })
          : null;
        const genre =
          artistData?.results?.find((r) => r.primaryGenreName)?.primaryGenreName?.trim() ||
          "Hip-Hop/Rap";
        const isCyrillic = /[а-яё]/i.test(currentTrack.title);

        const [sameArtistRes, genreRes] = await Promise.all([
          fetch(
            itunesBase +
              "?" +
              new URLSearchParams({
                term: mainArtist,
                media: "music",
                entity: "song",
                country: "RU",
                limit: "10",
              }).toString(),
          ),
          fetch(
            itunesBase +
              "?" +
              new URLSearchParams({
                term: isCyrillic ? `${genre} русский` : genre,
                media: "music",
                entity: "song",
                country: "RU",
                limit: "25",
              }).toString(),
          ),
        ]);

        if (cancelled) return;
        const parseSongs = async (res: Response): Promise<Track[]> => {
          if (!res.ok) return [];
          const d = (await res.json()) as {
            results?: Array<{
              trackId?: number;
              trackName?: string;
              artistName?: string;
              collectionName?: string;
              trackTimeMillis?: number;
              previewUrl?: string;
              artworkUrl100?: string;
            }>;
          };
          return (d.results ?? [])
            .filter((item) => item.trackName && item.artistName && item.previewUrl)
            .map((item) => ({
              id: "mix-" + String(item.trackId ?? Math.random()),
              title: item.trackName!.trim(),
              artist: item.artistName!.trim(),
              album: (item.collectionName ?? "").trim(),
              durationMs: item.trackTimeMillis ?? 30_000,
              audioUrl: item.previewUrl!,
              coverUrl: (item.artworkUrl100 ?? "").replace("100x100bb", "600x600bb"),
            }));
        };

        const [sameSongs, genreSongs] = await Promise.all([
          parseSongs(sameArtistRes),
          parseSongs(genreRes),
        ]);

        const seen = new Set<string>([makeTrackKey(currentTrack.title, currentTrack.artist)]);
        const mix: Track[] = [];
        const interleaved: Track[] = [];
        const maxLen = Math.max(sameSongs.length, genreSongs.length);
        for (let i = 0; i < maxLen; i++) {
          if (genreSongs[i]) interleaved.push(genreSongs[i]);
          if (sameSongs[i]) interleaved.push(sameSongs[i]);
        }

        for (const s of interleaved) {
          const k = makeTrackKey(s.title, s.artist);
          if (seen.has(k)) continue;
          seen.add(k);
          mix.push(s);
          if (mix.length >= 15) break;
        }

        if (!cancelled && mix.length > 0) {
          setAutoQueue(mix);
        }
      } catch {
        // при обрыве сети оставляем текущую очередь
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [currentTrack?.id]);

  useEffect(() => {
    if (!currentTrack || typeof navigator === "undefined" || !("mediaSession" in navigator)) {
      return;
    }
    const ms = navigator.mediaSession;
    if (typeof MediaMetadata !== "undefined") {
      ms.metadata = new MediaMetadata({
        title: currentTrack.title,
        artist: currentTrack.artist,
        album: currentTrack.album || "C.M.P Music",
        artwork: currentTrack.coverUrl
          ? [{ src: currentTrack.coverUrl, sizes: "512x512", type: "image/jpeg" }]
          : [],
      });
    }
    ms.playbackState = isPlaying ? "playing" : "paused";
    try {
      ms.setActionHandler("play", () => void togglePlay());
      ms.setActionHandler("pause", () => void togglePlay());
      ms.setActionHandler("previoustrack", () => stepTrack(-1));
      ms.setActionHandler("nexttrack", () => stepTrack(1));
    } catch {
      // часть браузеров поддерживает не все действия
    }
  }, [currentTrack?.id, currentTrack?.title, currentTrack?.artist, currentTrack?.coverUrl, isPlaying]);

  function openLyricsEditor() {
    if (!currentTrack) return;
    setDraftLyrics(currentTrack.lrcRaw ?? "");
    setRightTab("lyrics");
    setEditingLyrics(true);
  }

  function saveLyricsEditor() {
    if (!currentTrack) return;
    const normalized = normalizeLyricsInput(draftLyrics, currentTrack.durationMs);
    setTracks((prev) =>
      prev.map((t) => (t.id === currentTrack.id ? { ...t, lrcRaw: normalized } : t)),
    );
    const parsed = parseLrc(normalized);
    setSelectedIndices(parsed.slice(0, 4).map((_, i) => i));
    setEditingLyrics(false);
    setSearchStatus("");
    void updateCloudLyrics(currentTrack, normalized);
  }

  function toggleCardLine(idx: number) {
    setSelectedIndices((prev) =>
      prev.includes(idx)
        ? prev.filter((i) => i !== idx)
        : prev.length < 4
          ? [...prev, idx].sort((a, b) => a - b)
          : prev,
    );
  }

  function handleExportCard() {
    if (!currentTrack) return;
    const chosen = selectedIndices.map((i) => lyrics[i]?.text).filter(Boolean);
    if (chosen.length === 0) return;
    void downloadLyricsCard(currentTrack, chosen);
  }

  const durationMs = currentTrack?.durationMs ?? 0;
  const progressPct =
    durationMs > 0 ? Math.min(100, Math.max(0, (positionMs / durationMs) * 100)) : 0;
  const isCurrentArtistFollowed = currentTrack
    ? profile.followedArtists.some(
        (a) => a.toLowerCase() === currentTrack.artist.toLowerCase(),
      )
    : false;
  const tgHref = normalizeTgHref(profile.tgChannel);

  return (
    <div className="flex min-h-screen flex-col bg-transparent pb-[190px] text-[#f4eee2] md:pb-24">
      <GoldBackground />
      <SplashScreen />
      <header className="sticky top-0 z-40 flex items-center justify-between gap-2 border-b border-[#d4af6a]/20 bg-[#070605]/95 px-3 py-2.5 backdrop-blur-md sm:gap-3 sm:px-5 sm:py-3">
        <div className="flex shrink-0 items-center gap-3">
          <img decoding="async"
            src="/cmp-avatar.png"
            alt="C.M.P Connor Morris audio"
            className="h-9 w-9 rounded-full border border-[#d4af6a]/70 object-cover sm:h-10 sm:w-10"
          />
          <div className="hidden leading-tight sm:block">
            <div className="text-sm font-bold tracking-wider text-[#fae8b8]">C.M.P Music</div>
            <div className="text-[11px] text-[#9e8e70]">сделано с душой для своих</div>
          </div>
        </div>

        <div className="relative min-w-0 flex-1 md:flex-none md:w-full md:max-w-md">
          <input
            type="search"
            value={searchQuery}
            onFocus={() => setShowSuggestions(true)}
            onBlur={() => window.setTimeout(() => setShowSuggestions(false), 180)}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setShowSuggestions(true);
            }}
            placeholder="Поиск треков и исполнителей"
            className="w-full rounded-full border border-[#d4af6a]/30 bg-[#12100c]/90 px-4 py-2 text-xs text-[#f4eee2] placeholder-[#9e8e70]/75 outline-none focus:border-[#fae8b8]"
          />

          {showSuggestions && searchQuery.trim().length >= 2 && (
            <div className="absolute top-11 right-0 left-0 z-50 max-h-[430px] overflow-y-auto rounded-2xl border border-[#d4af6a]/45 bg-[#0d0a05]/95 p-2 shadow-[0_20px_50px_rgba(0,0,0,0.85)] backdrop-blur-xl">
              {catalogLoading ? (
                <div className="px-3 py-4 text-center text-xs text-[#9e8e70]">
                  Ищу треки и исполнителей...
                </div>
              ) : catalogArtists.length === 0 && catalogSongs.length === 0 ? (
                <div className="px-3 py-4 text-center text-xs text-[#9e8e70]">
                  Ничего не найдено — попробуй другой запрос
                </div>
              ) : (
                <div className="space-y-2">
                  {catalogArtists.length > 0 && (
                    <div className="space-y-1">
                      <div className="px-2.5 pt-1 text-[10px] font-bold uppercase tracking-wider text-[#d4af6a]">
                        Исполнители
                      </div>
                      {catalogArtists.map((artist) => (
                        <button
                          key={artist.id}
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            void pickCatalogArtist(artist);
                          }}
                          className="flex w-full items-center justify-between gap-3 rounded-xl px-2.5 py-2 text-left transition hover:bg-[#1e170b]"
                        >
                          <div className="flex min-w-0 items-center gap-3">
                            {artist.coverUrl ? (
                              <img loading="lazy" decoding="async"
                                src={artist.coverUrl}
                                alt={artist.name}
                                className="h-9 w-9 shrink-0 rounded-full border border-[#d4af6a]/45 object-cover"
                              />
                            ) : (
                              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#d4af6a]/45 bg-[#1a140a] text-xs font-bold text-[#fae8b8]">
                                {artist.name.slice(0, 1).toUpperCase()}
                              </div>
                            )}
                            <div className="min-w-0">
                              <div className="truncate text-xs font-semibold text-[#fff6dc]">
                                {artist.name}
                              </div>
                              <div className="truncate text-[11px] text-[#9e8e70]">
                                {artist.genre}
                              </div>
                            </div>
                          </div>
                          <span className="shrink-0 rounded-full border border-[#d4af6a]/35 px-2.5 py-0.5 text-[10px] text-[#fae8b8]">
                            Профиль
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {catalogSongs.length > 0 && (
                    <div className="space-y-1">
                      <div className="px-2.5 pt-1 text-[10px] font-bold uppercase tracking-wider text-[#d4af6a]">
                        Треки
                      </div>
                      {catalogSongs.map((song) => (
                        <button
                          key={song.id}
                          type="button"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            setShowSuggestions(false);
                            setSearchQuery("");
                            setCatalogArtists([]);
                            setCatalogSongs([]);
                            void playArtistSong(song);
                          }}
                          className="flex w-full items-center justify-between gap-3 rounded-xl px-2.5 py-2 text-left transition hover:bg-[#1e170b]"
                        >
                          <div className="flex min-w-0 items-center gap-3">
                            <img loading="lazy" decoding="async"
                              src={song.coverUrl}
                              alt={song.title}
                              className="h-9 w-9 shrink-0 rounded-lg border border-[#d4af6a]/30 object-cover"
                            />
                            <div className="min-w-0">
                              <div className="truncate text-xs font-semibold text-[#fff6dc]">
                                {song.title}
                              </div>
                              <div className="truncate text-[11px] text-[#9e8e70]">
                                {song.artist}
                              </div>
                            </div>
                          </div>
                          <span className="shrink-0 text-[10px] tabular-nums text-[#9e8e70]">
                            {formatTime(song.durationMs)}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="hidden shrink-0 items-center gap-2 md:flex">
          <div className="flex rounded-full border border-[#d4af6a]/30 bg-[#12100c] p-0.5 text-xs">
            <button
              onClick={() => { setMobileTab("home"); setView("home"); }}
              className={`rounded-full px-3 py-1 font-medium transition ${
                view === "home" ? "bg-[#d4af6a] text-[#0a0907]" : "text-[#9e8e70] hover:text-[#f4eee2]"
              }`}
            >
              Главная
            </button>
            <button
              onClick={() => { if (currentTrack) setSheetOpen(true); else setView("player"); }}
              className={`rounded-full px-3 py-1 font-medium transition ${
                view === "player" ? "bg-[#d4af6a] text-[#0a0907]" : "text-[#9e8e70] hover:text-[#f4eee2]"
              }`}
            >
              Текст
            </button>
          </div>
        </div>
        <div className="hidden shrink-0 md:block">
          <AuthBar
            tracks={tracks}
            onTrackDeleted={(id) => {
              setTracks((prev) => prev.filter((t) => t.id !== id));
              setActiveTrackId((cur) => (cur === id ? "" : cur));
            }}
          />
        </div>
      </header>

      {addingLink && (
        <div className="mx-auto mt-3 w-full max-w-none px-4">
          <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-[#d4af6a]/35 bg-[#120f0a] p-3">
            <input
              value={externalUrl}
              onChange={(e) => setExternalUrl(e.target.value)}
              placeholder="Ссылка на трек или плейлист YouTube Music / Spotify"
              className="min-w-[240px] flex-1 rounded-full border border-[#d4af6a]/25 bg-[#090806] px-4 py-1.5 text-xs text-[#f4eee2] outline-none focus:border-[#fae8b8]"
            />
            <input
              value={externalTitle}
              onChange={(e) => setExternalTitle(e.target.value)}
              placeholder="Название (необязательно)"
              className="w-48 rounded-full border border-[#d4af6a]/25 bg-[#090806] px-4 py-1.5 text-xs text-[#f4eee2] outline-none"
            />
            <button
              onClick={handleAddExternalLink}
              className="rounded-full bg-[#d4af6a] px-4 py-1.5 text-xs font-bold text-[#0a0907]"
            >
              Добавить
            </button>
            <button
              onClick={() => setAddingLink(false)}
              className="rounded-full px-2 py-1 text-xs text-[#9e8e70]"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {remoteSync && (
        <div className="mx-auto mt-3 w-full max-w-none px-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#d4af6a]/45 bg-[#19140c] px-4 py-2.5">
            <div className="text-xs text-[#f4eee2]">
              <span className="text-[#9e8e70]">Слушали на {remoteSync.deviceLabel}: </span>
              <span className="font-semibold text-[#fae8b8]">{remoteSync.title}</span>
              {remoteSync.artist ? ` — ${remoteSync.artist}` : ""}
              <span className="text-[#d4af6a]"> · {formatTime(remoteSync.positionMs)}</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => void handleResumeFromOtherDevice()}
                className="rounded-full bg-[#fae8b8] px-3.5 py-1 text-xs font-bold text-[#0a0907]"
              >
                Продолжить
              </button>
              <button
                onClick={() => setRemoteSync(null)}
                className="rounded-full px-2 py-1 text-xs text-[#9e8e70] hover:text-[#f4eee2]"
              >
                ✕
              </button>
            </div>
          </div>
        </div>
      )}

      {syncNotice && (
        <div className="mx-auto mt-2 w-full max-w-none px-4 text-xs text-[#d4af6a]">
          {syncNotice}
        </div>
      )}

      <div className="mx-auto grid w-full max-w-none flex-1 grid-cols-1">
        {profileModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Профиль"
          onClick={() => setProfileModalOpen(false)}
          className="fixed inset-0 z-[9200] flex items-end justify-center bg-black/75 backdrop-blur-md md:items-center md:p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-h-[88dvh] w-full max-w-xl overflow-y-auto rounded-t-2xl border border-b-0 border-[#d4af6a]/35 bg-[#120e07]/95 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-2xl md:max-h-[88dvh] md:rounded-2xl md:border-b md:p-5"
          >
            <div className="mb-4 flex items-center justify-between border-b border-[#d4af6a]/20 pb-3">
              <span className="text-sm font-bold tracking-wide text-[#fae8b8]">Личный профиль</span>
              <button
                type="button"
                onClick={() => setProfileModalOpen(false)}
                aria-label="Закрыть профиль"
                className="flex h-8 w-8 items-center justify-center rounded-full border border-[#d4af6a]/35 bg-[#1b150b] text-xs text-[#fae8b8] transition hover:border-[#fae8b8]"
              >
                ✕
              </button>
            </div>
            <aside className="flex flex-col gap-6 border-b border-[#d4af6a]/20 bg-transparent p-5 lg:border-r lg:border-b-0">
          <div>
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-xl font-bold text-[#fae8b8]">{profile.name}</h2>
              <button
                onClick={() => setEditingProfile((v) => !v)}
                className="rounded-full border border-[#d4af6a]/30 px-2.5 py-0.5 text-[11px] text-[#d4af6a] hover:border-[#fae8b8]"
              >
                {editingProfile ? "Готово" : "Изменить"}
              </button>
            </div>

            <div className="overflow-hidden rounded-2xl border border-[#d4af6a]/35 bg-[#100d09]">
              <div className="relative h-36 w-full bg-[linear-gradient(125deg,#2a2113,#110e09_60%,#21190e)]">
                {profile.bannerUrl && (
                  <img decoding="async"
                    src="/cmp-avatar.png"
                    alt="Баннер профиля"
                    className="h-full w-full object-cover"
                  />
                )}
                <label className="absolute right-2 bottom-2 cursor-pointer rounded-full border border-[#d4af6a]/50 bg-[#090806]/80 px-2.5 py-1 text-[10px] text-[#fae8b8] backdrop-blur">
                  Баннер
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => handleBannerUpload(e.target.files?.[0] ?? null)}
                  />
                </label>
              </div>

              <div className="relative px-5 pt-12 pb-5 text-sm">
                <label className="group absolute -top-10 left-5 h-20 w-20 cursor-pointer overflow-hidden rounded-full border-2 border-[#080706] ring-2 ring-[#d4af6a]/75">
                  <img decoding="async"
                    src={profile.avatarUrl || "/cmp-avatar.png"}
                    alt="Аватар"
                    className="h-full w-full object-cover"
                  />
                  <span className="absolute inset-0 flex items-center justify-center bg-transparent/70 text-[10px] font-semibold text-[#fae8b8] opacity-0 transition group-hover:opacity-100">
                    Аватар
                  </span>
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => handleAvatarUpload(e.target.files?.[0] ?? null)}
                  />
                </label>

                {editingProfile ? (
                  <div className="space-y-2">
                    <input
                      value={profile.name}
                      onChange={(e) => updateProfile({ ...profile, name: e.target.value })}
                      placeholder="Никнейм"
                      className="w-full rounded-lg border border-[#d4af6a]/25 bg-[#0a0907] px-2.5 py-1.5 text-xs text-[#f4eee2] outline-none"
                    />
                    <textarea
                      value={profile.bio}
                      onChange={(e) => updateProfile({ ...profile, bio: e.target.value })}
                      rows={2}
                      placeholder="Описание как в ТГ"
                      className="w-full rounded-lg border border-[#d4af6a]/25 bg-[#0a0907] px-2.5 py-1.5 text-xs text-[#f4eee2] outline-none"
                    />
                    <input
                      value={profile.tgChannel}
                      onChange={(e) => updateProfile({ ...profile, tgChannel: e.target.value })}
                      placeholder="Ссылка на ТГК (@channel или https://t.me...)"
                      className="w-full rounded-lg border border-[#d4af6a]/25 bg-[#0a0907] px-2.5 py-1.5 text-xs text-[#f4eee2] outline-none"
                    />
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="flex gap-4 text-xs text-[#9e8e70]">
                      <span>
                        <strong className="text-[#fae8b8]">{tracks.length}</strong> треков
                      </span>
                      <span>
                        <strong className="text-[#fae8b8]">{totalPlays}</strong> просл.
                      </span>
                      <span>
                        <strong className="text-[#fae8b8]">{profile.followedArtists.length}</strong>{" "}
                        подп.
                      </span>
                    </div>

                    <div className="space-y-1.5 border-t border-[#d4af6a]/15 pt-3 text-xs">
                      <div className="truncate">
                        <span className="text-[#9e8e70]">Любимый исполнитель: </span>
                        <span className="text-[#f4eee2]">{favoriteArtist || "—"}</span>
                      </div>
                      <div className="truncate">
                        <span className="text-[#9e8e70]">Любимая песня: </span>
                        <span className="text-[#f4eee2]">{favoriteTrack?.title || "—"}</span>
                      </div>
                    </div>

                    {profile.bio && (
                      <p className="border-t border-[#d4af6a]/15 pt-3 text-xs leading-relaxed text-[#f4eee2]/85">
                        {profile.bio}
                      </p>
                    )}

                    {tgHref ? (
                      <a
                        href={tgHref}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-block rounded-full border border-[#d4af6a]/45 bg-[#19140c] px-3 py-1 text-[11px] font-medium text-[#fae8b8] hover:border-[#fae8b8]"
                      >
                        ТГК: {profile.tgChannel}
                      </a>
                    ) : (
                      <button
                        onClick={() => setEditingProfile(true)}
                        className="text-[11px] text-[#9e8e70] underline decoration-[#d4af6a]/40 hover:text-[#fae8b8]"
                      >
                        + Добавить ссылку на ТГК
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="flex-1">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-lg font-bold text-[#fae8b8]">Друзья</h2>
              <button
                onClick={() => setAddingFriend((v) => !v)}
                className="rounded-full border border-[#d4af6a]/30 px-2.5 py-0.5 text-[11px] text-[#d4af6a] hover:border-[#fae8b8]"
              >
                {addingFriend ? "✕" : "+ Друг"}
              </button>
            </div>

            {addingFriend && (
              <div className="mb-3 space-y-2 rounded-xl border border-[#d4af6a]/25 bg-[#100d09] p-3">
                <input
                  value={friendName}
                  onChange={(e) => setFriendName(e.target.value)}
                  placeholder="Имя друга"
                  className="w-full rounded-lg border border-[#d4af6a]/25 bg-[#0a0907] px-2.5 py-1.5 text-xs text-[#f4eee2] outline-none"
                />
                <input
                  value={friendArtist}
                  onChange={(e) => setFriendArtist(e.target.value)}
                  placeholder="Любимый исполнитель"
                  className="w-full rounded-lg border border-[#d4af6a]/25 bg-[#0a0907] px-2.5 py-1.5 text-xs text-[#f4eee2] outline-none"
                />
                <button
                  onClick={handleAddFriend}
                  className="w-full rounded-full bg-[#d4af6a] py-1.5 text-xs font-bold text-[#0a0907]"
                >
                  Добавить
                </button>
              </div>
            )}

            {friends.length === 0 ? (
              <p className="text-xs text-[#9e8e70]/75">
                Добавь друзей и их любимых артистов — подтянем их треки в среднюю колонку.
              </p>
            ) : (
              <div className="space-y-2">
                {friends.map((friend) => (
                  <div
                    key={friend.id}
                    className="flex items-center gap-2.5 rounded-xl border border-[#d4af6a]/15 bg-[#100d09] px-3 py-2"
                  >
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#1d170e] text-xs font-bold text-[#fae8b8]">
                      {friend.name.slice(0, 1).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-[#f4eee2]">
                        {friend.name}
                      </div>
                      <div className="truncate text-[11px] text-[#9e8e70]">
                        {friend.favoriteArtist || "Слушает C.M.P"}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>

            <div className="mt-2 border-t border-[#d4af6a]/20 px-5 pt-4 pb-1 md:hidden">
              <div className="mb-2.5 text-[11px] font-bold uppercase tracking-wider text-[#d4af6a]">
                Аккаунт
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <AuthBar
                  tracks={tracks}
                  onTrackDeleted={(id) => {
                    setTracks((prev) => prev.filter((t) => t.id !== id));
                    setActiveTrackId((cur) => (cur === id ? "" : cur));
                  }}
                />
              </div>
            </div>
          </div>
        </div>
      )}

        {view === "home" && mobileTab !== "library" ? (
          <main className="col-span-full flex w-full min-w-0 flex-col bg-transparent">
            <section className="border-b border-[#d4af6a]/20 p-5">
              <h2 className="mb-4 text-lg font-bold text-[#fae8b8]">Послушать еще раз</h2>
              <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 xl:grid-cols-5">
                {Array.from({ length: 5 }).map((_, idx) => {
                  const track = listenAgainTracks[idx];
                  if (!track) {
                    return (
                      <div
                        key={`again-empty-${idx}`}
                        className="flex aspect-square flex-col items-center justify-center rounded-xl border border-[#d4af6a]/20 bg-[#100d09]/70 p-3 text-center text-[11px] text-[#9e8e70]/55"
                      >
                        <span className="mb-1 text-base text-[#d4af6a]/40">♪</span>
                        <span>Появится после прослушивания</span>
                      </div>
                    );
                  }
                  return (
                    <button
                      key={track.id}
                      onClick={() => void playArtistSong(track)}
                      className="group flex flex-col text-left"
                    >
                      <div className="aspect-square w-full overflow-hidden rounded-xl border border-[#d4af6a]/30 bg-[#12100c]">
                        {track.coverUrl ? (
                          <img loading="lazy" decoding="async"
                            src={track.coverUrl}
                            alt={track.title}
                            className="h-full w-full object-cover transition group-hover:scale-105"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center bg-transparent text-2xl text-[#d4af6a]">
                            ♪
                          </div>
                        )}
                      </div>
                      <span className="mt-2 truncate text-xs font-semibold text-[#f4eee2]">
                        {track.title}
                      </span>
                      <span className="truncate text-[11px] text-[#9e8e70]">{track.artist}</span>
                    </button>
                  );
                })}
              </div>
            </section>

            <section className="grid flex-1 md:grid-cols-3">
              <div className="border-b border-[#d4af6a]/20 p-5 md:border-r md:border-b-0">
                <h3 className="mb-4 text-sm font-bold text-[#fae8b8]">
                  Песни из подписок на исполнителей
                </h3>
                <div className="space-y-3">
                  {(() => {
                    const pool = tracks.length > 0
                      ? [...tracks].sort((a, b) => a.title.localeCompare(b.title)).slice(0, 6)
                      : cmpChartEntries.slice(0, 6).map((c) => ({ id: `sub-${c.rank}`, title: c.title, artist: c.artist, coverUrl: c.coverUrl, durationMs: c.durationMs }));
                    return pool.map((item) => (
                      <button
                        key={`sub-fill-${item.id}`}
                        type="button"
                        onClick={() => void playQuickEntry(item.title, item.artist, undefined, item.coverUrl, item.durationMs)}
                        className="flex w-full items-center justify-between gap-2 rounded-xl border border-[#d4af6a]/20 bg-[#120e07]/75 px-3 py-2 text-left transition hover:border-[#fae8b8]/50"
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-xs font-semibold text-[#fff7df]">{item.title}</span>
                          <span className="block truncate text-[11px] text-[#d7c69d]">{item.artist}</span>
                        </span>
                        <span className="shrink-0 text-xs text-[#fae8b8]">▶</span>
                      </button>
                    ));
                  })()}
                  {Array.from({ length: 0 }).map((_, idx) => {
                    const track = followedTracks[idx];
                    if (!track) {
                      return (
                        <div key={`sub-slot-${idx}`} className="flex items-center gap-3">
                          <div className="h-12 w-12 shrink-0 rounded-lg border border-[#d4af6a]/25 bg-[#100d09]" />
                          <div className="h-2.5 w-28 rounded bg-[#18140e]" />
                        </div>
                      );
                    }
                    return (
                      <button
                        key={`sub-${track.id}-${idx}`}
                        onClick={() => void playArtistSong(track)}
                        className="flex w-full items-center gap-3 rounded-lg text-left hover:bg-[#14110c]"
                      >
                        {track.coverUrl ? (
                          <img loading="lazy" decoding="async"
                            src={track.coverUrl}
                            alt={track.title}
                            className="h-12 w-12 shrink-0 rounded-lg border border-[#d4af6a]/30 object-cover"
                          />
                        ) : (
                          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-[#d4af6a]/30 bg-[#12100c] text-sm text-[#d4af6a]">
                            ♪
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold text-[#f4eee2]">
                            {track.title}
                          </div>
                          <div className="truncate text-[11px] text-[#9e8e70]">{track.artist}</div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="border-b border-[#d4af6a]/20 p-5 md:border-r md:border-b-0">
                <h3 className="mb-4 text-sm font-bold text-[#fae8b8]">
                  Песни исполнителей ваших друзей
                </h3>
                <div className="space-y-3.5">
                  <p className="mb-2 rounded-xl border border-[#d4af6a]/20 bg-[#120e07]/70 px-3 py-2 text-xs text-[#d7c69d]">У вас пока нет друзей</p>
                  {Array.from({ length: 0 }).map((_, idx) => {
                    const track = friendArtistTracks[idx];
                    if (!track) {
                      return (
                        <div key={`fr-slot-${idx}`} className="flex items-center gap-3">
                          <div className="h-12 w-12 shrink-0 rounded-lg border border-[#d4af6a]/25 bg-[#100d09]" />
                          <div className="h-2.5 w-28 rounded bg-[#18140e]" />
                        </div>
                      );
                    }
                    return (
                      <button
                        key={`fr-${track.id}-${idx}`}
                        onClick={() => void playArtistSong(track)}
                        className="flex w-full items-center gap-3 rounded-lg text-left hover:bg-[#14110c]"
                      >
                        {track.coverUrl ? (
                          <img loading="lazy" decoding="async"
                            src={track.coverUrl}
                            alt={track.title}
                            className="h-12 w-12 shrink-0 rounded-lg border border-[#d4af6a]/30 object-cover"
                          />
                        ) : (
                          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-[#d4af6a]/30 bg-[#12100c] text-sm text-[#d4af6a]">
                            ♪
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold text-[#f4eee2]">
                            {track.title}
                          </div>
                          <div className="truncate text-[11px] text-[#9e8e70]">{track.artist}</div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="p-5">
                <h3 className="mb-4 text-sm font-bold text-[#fae8b8]">
                  Рекомендуем{recSeedArtist ? ` · ${recSeedArtist}` : ""}
                </h3>
                <div className="space-y-3">
                  {(() => {
                    const pool = tracks.length > 0
                      ? [...tracks].reverse().slice(0, 5)
                      : cmpChartEntries.slice(6, 11).map((c) => ({ id: `rec-${c.rank}`, title: c.title, artist: c.artist, coverUrl: c.coverUrl, durationMs: c.durationMs }));
                    return pool.map((item) => (
                      <button
                        key={`rec-fill-${item.id}`}
                        type="button"
                        onClick={() => void playQuickEntry(item.title, item.artist, undefined, item.coverUrl, item.durationMs)}
                        className="flex w-full items-center justify-between gap-2 rounded-xl border border-[#d4af6a]/20 bg-[#120e07]/75 px-3 py-2 text-left transition hover:border-[#fae8b8]/50"
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-xs font-semibold text-[#fff7df]">{item.title}</span>
                          <span className="block truncate text-[11px] text-[#d7c69d]">{item.artist}</span>
                        </span>
                        <span className="shrink-0 text-xs text-[#fae8b8]">▶</span>
                      </button>
                    ));
                  })()}
                  {Array.from({ length: 0 }).map((_, idx) => {
                    const track = recommendedTracks[idx] ?? filteredTracks[idx];
                    if (!track) {
                      return (
                        <div
                          key={`rec-slot-${idx}`}
                          className="h-14 w-full rounded-xl border border-[#d4af6a]/25 bg-[#100d09]"
                        />
                      );
                    }
                    return (
                      <button
                        key={`rec-${track.id}-${idx}`}
                        onClick={() => void playArtistSong(track)}
                        className="flex h-14 w-full items-center justify-between gap-3 rounded-xl border border-[#d4af6a]/30 bg-[#120f0a] px-3 text-left transition hover:border-[#fae8b8]"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          {track.coverUrl ? (
                            <img loading="lazy" decoding="async"
                              src={track.coverUrl}
                              alt={track.title}
                              className="h-9 w-9 shrink-0 rounded-md object-cover"
                            />
                          ) : (
                            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-[#1a150d] text-xs text-[#d4af6a]">
                              ♪
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="truncate text-xs font-semibold text-[#f4eee2]">
                              {track.title}
                            </div>
                            <div className="truncate text-[11px] text-[#9e8e70]">{track.artist}</div>
                          </div>
                        </div>
                        <span className="shrink-0 text-[11px] text-[#9e8e70]">
                          {formatTime(track.durationMs)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </section>
            <section className="border-t border-[#d4af6a]/20 p-5">
              <div className="mb-4 flex items-center justify-between">
                <h3 className="text-sm font-bold text-[#fae8b8]">Чарты · Топ 1–50</h3>
                <span className="text-[11px] text-[#d7c69d]">Яндекс Музыка · {cmpChartEntries.length} треков</span>
              </div>
              <div className="divide-y divide-[#d4af6a]/15 overflow-hidden rounded-2xl border border-[#d4af6a]/20 bg-[#120e07]/75">
                {cmpChartEntries.map((item) => (
                  <button
                    key={`chart-${item.rank}-${item.title}`}
                    type="button"
                    onClick={() => void playQuickEntry(item.title, item.artist, item.videoId, item.coverUrl, item.durationMs)}
                    className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition hover:bg-[#fae8b8]/10 active:bg-[#fae8b8]/15"
                  >
                    <span className="w-7 shrink-0 text-center text-xs font-bold tabular-nums text-[#f5d77f]">
                      {item.rank}
                    </span>
                    <div className="h-10 w-10 shrink-0 overflow-hidden rounded-lg border border-[#d4af6a]/25 bg-[#1b150b]">
                      {item.coverUrl ? (
                        <img decoding="async"
                          src={item.coverUrl}
                          alt={item.title}
                          loading="lazy"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <span className="flex h-full w-full items-center justify-center text-xs text-[#d4af6a]/70">
                          ♪
                        </span>
                      )}
                    </div>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-semibold text-[#fff7df]">
                        {item.title}
                      </span>
                      <span className="block truncate text-[11px] text-[#d7c69d]">
                        {item.artist}
                      </span>
                    </span>
                    <span className="shrink-0 text-[11px] tabular-nums text-[#d7c69d]">
                      {typeof item.durationMs === "number" && item.durationMs > 0
                        ? formatTime(item.durationMs)
                        : "—:—"}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          </main>
        ) : view === "artist" && artistProfile ? (
          <main className="flex flex-col gap-6 bg-transparent p-6 md:p-8">
            <div className="flex flex-wrap items-center gap-5 border-b border-[#d4af6a]/20 pb-6">
              {artistProfile.coverUrl ? (
                <img decoding="async"
                  src={artistProfile.coverUrl}
                  alt={artistProfile.name}
                  className="h-28 w-28 shrink-0 rounded-full border-2 border-[#d4af6a]/65 object-cover shadow-[0_14px_40px_rgba(0,0,0,0.65)]"
                />
              ) : (
                <div className="flex h-28 w-28 shrink-0 items-center justify-center rounded-full border-2 border-[#d4af6a]/65 bg-[#19130a] text-3xl font-bold text-[#fae8b8]">
                  {artistProfile.name.slice(0, 1).toUpperCase()}
                </div>
              )}

              <div className="min-w-0 flex-1">
                <div className="text-[11px] uppercase tracking-[0.2em] text-[#d4af6a]">
                  {artistProfile.genre}
                </div>
                <h1 className="mt-1 truncate text-3xl font-bold text-[#fff6dc]">
                  {artistProfile.name}
                </h1>
                <div className="mt-3 flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={artistProfile.songs.length === 0}
                    onClick={() =>
                      artistProfile.songs[0] && void playArtistSong(artistProfile.songs[0])
                    }
                    className="rounded-full bg-gradient-to-r from-[#fae8b8] via-[#d4af6a] to-[#a8823c] px-5 py-2 text-xs font-bold text-[#0a0907] disabled:opacity-40"
                  >
                    Слушать
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleFollowArtist(artistProfile.name)}
                    className="rounded-full border border-[#d4af6a]/45 bg-[#14110d] px-4 py-2 text-xs font-medium text-[#fae8b8] hover:border-[#fae8b8]"
                  >
                    {profile.followedArtists.some(
                      (a) => a.toLowerCase() === artistProfile.name.toLowerCase(),
                    )
                      ? "В подписках ✓"
                      : "+ Подписаться"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setView("home")}
                    className="rounded-full border border-[#d4af6a]/25 px-3.5 py-2 text-xs text-[#9e8e70] hover:text-[#f4eee2]"
                  >
                    На главную
                  </button>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap gap-5 border-b border-[#d4af6a]/20">
              {(
                [
                  { id: "songs", label: `Треки (${artistProfile.songs.length})` },
                  {
                    id: "album",
                    label: `Альбомы (${artistProfile.releases.filter((r) => r.kind === "album").length})`,
                  },
                  {
                    id: "ep",
                    label: `EP (${artistProfile.releases.filter((r) => r.kind === "ep").length})`,
                  },
                  {
                    id: "single",
                    label: `Синглы (${artistProfile.releases.filter((r) => r.kind === "single").length})`,
                  },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setArtistTab(tab.id);
                    setSelectedRelease(null);
                  }}
                  className={`border-b-2 pb-2.5 text-xs font-bold uppercase tracking-widest transition ${
                    artistTab === tab.id
                      ? "border-[#fae8b8] text-[#fae8b8]"
                      : "border-transparent text-[#9e8e70] hover:text-[#f4eee2]"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {artistProfile.loading ? (
              <p className="py-10 text-center text-xs text-[#9e8e70]">Загружаю дискографию...</p>
            ) : selectedRelease ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-4">
                  <button
                    type="button"
                    onClick={() => setSelectedRelease(null)}
                    className="rounded-full border border-[#d4af6a]/35 px-3 py-1.5 text-xs text-[#fae8b8] hover:border-[#fae8b8]"
                  >
                    ← Назад к релизам
                  </button>
                  {selectedRelease.release.coverUrl && (
                    <img loading="lazy" decoding="async"
                      src={selectedRelease.release.coverUrl}
                      alt={selectedRelease.release.title}
                      className="h-14 w-14 rounded-xl border border-[#d4af6a]/30 object-cover"
                    />
                  )}
                  <div className="min-w-0">
                    <div className="truncate text-base font-bold text-[#fff6dc]">
                      {selectedRelease.release.title}
                    </div>
                    <div className="text-xs text-[#9e8e70]">
                      {selectedRelease.release.year ? `${selectedRelease.release.year} · ` : ""}
                      {selectedRelease.release.trackCount} трек.
                    </div>
                  </div>
                </div>

                {selectedRelease.loading ? (
                  <p className="py-8 text-center text-xs text-[#9e8e70]">Загружаю треклист...</p>
                ) : selectedRelease.songs.length === 0 ? (
                  <p className="py-8 text-center text-xs text-[#9e8e70]">
                    Треки этого релиза не найдены
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {selectedRelease.songs.map((song, idx) => (
                      <button
                        key={song.id}
                        type="button"
                        onClick={() => void playArtistSong(song)}
                        className="flex w-full items-center justify-between gap-4 rounded-xl border border-transparent px-3 py-2.5 text-left transition hover:border-[#d4af6a]/30 hover:bg-[#17120b]"
                      >
                        <div className="flex min-w-0 items-center gap-3.5">
                          <span className="w-5 shrink-0 text-right text-xs tabular-nums text-[#9e8e70]">
                            {idx + 1}
                          </span>
                          <div className="min-w-0">
                            <div className="truncate text-sm font-semibold text-[#f4eee2]">
                              {song.title}
                            </div>
                            <div className="truncate text-xs text-[#9e8e70]">{song.artist}</div>
                          </div>
                        </div>
                        <span className="shrink-0 text-xs tabular-nums text-[#9e8e70]">
                          {formatTime(song.durationMs)}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : artistTab === "songs" ? (
              artistProfile.songs.length === 0 ? (
                <p className="py-10 text-center text-xs text-[#9e8e70]">
                  Треки этого исполнителя пока не найдены
                </p>
              ) : (
                <div className="space-y-1.5">
                  {artistProfile.songs.map((song, idx) => (
                    <button
                      key={song.id}
                      type="button"
                      onClick={() => void playArtistSong(song)}
                      className="flex w-full items-center justify-between gap-4 rounded-xl border border-transparent px-3 py-2.5 text-left transition hover:border-[#d4af6a]/30 hover:bg-[#17120b]"
                    >
                      <div className="flex min-w-0 items-center gap-3.5">
                        <span className="w-5 shrink-0 text-right text-xs tabular-nums text-[#9e8e70]">
                          {idx + 1}
                        </span>
                        {song.coverUrl ? (
                          <img loading="lazy" decoding="async"
                            src={song.coverUrl}
                            alt={song.title}
                            className="h-11 w-11 shrink-0 rounded-lg border border-[#d4af6a]/25 object-cover"
                          />
                        ) : (
                          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-[#18130c] text-xs text-[#d4af6a]">
                            ♪
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="truncate text-sm font-semibold text-[#f4eee2]">
                            {song.title}
                          </div>
                          <div className="truncate text-xs text-[#9e8e70]">{song.artist}</div>
                        </div>
                      </div>
                      <span className="shrink-0 text-xs tabular-nums text-[#9e8e70]">
                        {formatTime(song.durationMs)}
                      </span>
                    </button>
                  ))}
                </div>
              )
            ) : (
              (() => {
                const list = artistProfile.releases.filter((r) => r.kind === artistTab);
                if (list.length === 0) {
                  return (
                    <p className="py-10 text-center text-xs text-[#9e8e70]">
                      В этом разделе пока пусто
                    </p>
                  );
                }
                return (
                  <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
                    {list.map((rel) => (
                      <button
                        key={rel.collectionId}
                        type="button"
                        onClick={() => void openArtistRelease(rel)}
                        className="group flex flex-col text-left"
                      >
                        <div className="aspect-square w-full overflow-hidden rounded-xl border border-[#d4af6a]/30 bg-[#12100c]">
                          {rel.coverUrl ? (
                            <img loading="lazy" decoding="async"
                              src={rel.coverUrl}
                              alt={rel.title}
                              className="h-full w-full object-cover transition group-hover:scale-105"
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center text-2xl text-[#d4af6a]">
                              ♪
                            </div>
                          )}
                        </div>
                        <span className="mt-2 truncate text-xs font-semibold text-[#f4eee2]">
                          {rel.title}
                        </span>
                        <span className="truncate text-[11px] text-[#9e8e70]">
                          {rel.year ? `${rel.year} · ` : ""}
                          {rel.trackCount} трек.
                        </span>
                      </button>
                    ))}
                  </div>
                );
              })()
            )}
          </main>
        ) : mobileTab === "library" && view !== "player" ? (
          <main className="col-span-full flex w-full min-w-0 flex-col gap-4 bg-transparent p-4 sm:p-5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-xl font-bold text-[#fae8b8]">Библиотека</h2>
                <p className="mt-0.5 text-[11px] text-[#9e8e70]">Недавнее, свои треки и подписки</p>
              </div>
              <label className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-gradient-to-r from-[#fae8b8] via-[#d4af6a] to-[#a8823c] px-4 py-2 text-xs font-bold text-[#0a0907] active:scale-95">
                <svg viewBox="0 0 24 24" className="h-4 w-4 fill-current" aria-hidden="true">
                  <path d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6V5z" />
                </svg>
                Загрузить
                <input
                  type="file"
                  multiple
                  accept="audio/*,.mp3,.m4a,.wav,.flac,.ogg,.aac,.lrc"
                  className="hidden"
                  onChange={(e) => {
                    void handleLocalFiles(e.target.files);
                    e.target.value = "";
                  }}
                />
              </label>
            </div>

            <div className="flex gap-2 overflow-x-auto pb-1">
              {(
                [
                  { id: "recent", label: "Недавние", count: recentTracks.length },
                  { id: "tracks", label: "Мои треки", count: tracks.length },
                  { id: "artists", label: "Подписки", count: profile.followedArtists.length },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setLibraryTab(tab.id)}
                  className={`shrink-0 rounded-full border px-3.5 py-1.5 text-xs font-medium transition ${
                    libraryTab === tab.id
                      ? "border-[#fae8b8] bg-[#d4af6a] text-[#0a0907]"
                      : "border-[#d4af6a]/30 bg-[#12100c] text-[#9e8e70]"
                  }`}
                >
                  {tab.label}
                  <span className="ml-1.5 text-[10px] opacity-70">{tab.count}</span>
                </button>
              ))}
            </div>

            {libraryTab === "recent" &&
              (recentTracks.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[#d4af6a]/25 bg-[#100d09]/70 px-4 py-10 text-center text-xs text-[#9e8e70]">
                  Здесь появятся треки, которые ты слушал
                </div>
              ) : (
                <div className="divide-y divide-[#d4af6a]/15 overflow-hidden rounded-2xl border border-[#d4af6a]/20 bg-[#120e07]/75">
                  {recentTracks.map((track, idx) => (
                    <button
                      key={`recent-${track.id}-${idx}`}
                      type="button"
                      onClick={() => void playArtistSong(track)}
                      className="flex w-full items-center gap-3 px-3 py-2.5 text-left transition hover:bg-[#fae8b8]/10 active:bg-[#fae8b8]/15"
                    >
                      {track.coverUrl ? (
                        <img
                          loading="lazy"
                          decoding="async"
                          src={track.coverUrl}
                          alt={track.title}
                          className="h-11 w-11 shrink-0 rounded-lg border border-[#d4af6a]/25 object-cover"
                        />
                      ) : (
                        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-[#d4af6a]/25 bg-[#1b150b] text-sm text-[#d4af6a]">
                          ♪
                        </span>
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-semibold text-[#fff7df]">
                          {track.title}
                        </span>
                        <span className="block truncate text-[11px] text-[#9e8e70]">
                          {track.artist}
                        </span>
                      </span>
                      <span className="shrink-0 text-[11px] tabular-nums text-[#9e8e70]">
                        {formatTime(track.durationMs)}
                      </span>
                    </button>
                  ))}
                </div>
              ))}

            {libraryTab === "tracks" &&
              (tracks.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[#d4af6a]/25 bg-[#100d09]/70 px-4 py-10 text-center text-xs text-[#9e8e70]">
                  Пока пусто. Загрузи свои треки кнопкой «Загрузить» или найди что-нибудь в поиске.
                </div>
              ) : (
                <div className="divide-y divide-[#d4af6a]/15 overflow-hidden rounded-2xl border border-[#d4af6a]/20 bg-[#120e07]/75">
                  {tracks.map((track, idx) => (
                    <button
                      key={`lib-${track.id}-${idx}`}
                      type="button"
                      onClick={() => void playArtistSong(track)}
                      className="flex w-full items-center gap-3 px-3 py-2.5 text-left transition hover:bg-[#fae8b8]/10 active:bg-[#fae8b8]/15"
                    >
                      {track.coverUrl ? (
                        <img
                          loading="lazy"
                          decoding="async"
                          src={track.coverUrl}
                          alt={track.title}
                          className="h-11 w-11 shrink-0 rounded-lg border border-[#d4af6a]/25 object-cover"
                        />
                      ) : (
                        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-[#d4af6a]/25 bg-[#1b150b] text-sm text-[#d4af6a]">
                          ♪
                        </span>
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-semibold text-[#fff7df]">
                          {track.title}
                        </span>
                        <span className="block truncate text-[11px] text-[#9e8e70]">
                          {track.artist}
                        </span>
                      </span>
                      <span className="shrink-0 text-[11px] tabular-nums text-[#9e8e70]">
                        {formatTime(track.durationMs)}
                      </span>
                    </button>
                  ))}
                </div>
              ))}

            {libraryTab === "artists" &&
              (profile.followedArtists.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[#d4af6a]/25 bg-[#100d09]/70 px-4 py-10 text-center text-xs text-[#9e8e70]">
                  Подпишись на исполнителя — он появится здесь
                </div>
              ) : (
                <div className="divide-y divide-[#d4af6a]/15 overflow-hidden rounded-2xl border border-[#d4af6a]/20 bg-[#120e07]/75">
                  {profile.followedArtists.map((artistName) => (
                    <div
                      key={`followed-${artistName}`}
                      className="flex w-full items-center gap-3 px-3 py-2.5"
                    >
                      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[#d4af6a]/40 bg-[#1b150b] text-sm font-bold text-[#fae8b8]">
                        {artistName.slice(0, 1).toUpperCase()}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-[#fff7df]">
                        {artistName}
                      </span>
                      <button
                        type="button"
                        onClick={() => void openFollowedArtist(artistName)}
                        className="shrink-0 rounded-full border border-[#d4af6a]/40 px-3 py-1 text-[11px] text-[#fae8b8] active:scale-95"
                      >
                        Открыть
                      </button>
                    </div>
                  ))}
                </div>
              ))}
          </main>
        ) : !currentTrack ? (
          <main className="flex flex-col items-center justify-center gap-3 bg-transparent p-10 text-center">
            <h1 className="text-2xl font-bold text-[#fae8b8]">Трек ещё не выбран</h1>
            <p className="text-xs text-[#9e8e70]">
              Найди исполнителя в поиске сверху или выбери трек на главной
            </p>
            <button
              type="button"
              onClick={() => setView("home")}
              className="mt-1 rounded-full bg-gradient-to-r from-[#fae8b8] via-[#d4af6a] to-[#a8823c] px-6 py-2.5 text-xs font-bold text-[#0a0907]"
            >
              На главную
            </button>
          </main>
        ) : (
          <main className="grid gap-6 bg-transparent p-6 md:grid-cols-[minmax(260px,380px)_1fr] md:p-8">
            <div className="flex flex-col items-center gap-5 md:sticky md:top-24 md:self-start">
              <div className="aspect-square w-full max-w-[340px] overflow-hidden rounded-2xl border border-[#d4af6a]/30 bg-[#12100c] shadow-[0_24px_70px_rgba(0,0,0,0.75)]">
                {extractYtVideoId(currentTrack.audioUrl) ? (
                  <>
                    <div
                      aria-hidden="true"
                      className="fixed right-2 bottom-[148px] z-40 h-[92px] w-[164px] overflow-hidden rounded-xl border border-[#d4af6a]/45 bg-black opacity-90 shadow-lg md:bottom-[98px]"
                    >
                      <YouTubeFullPlayer
                        videoId={extractYtVideoId(currentTrack.audioUrl)!}
                        volume={volume}
                        command={ytCmd}
                        onProgress={(pos, dur, playing) => {
                          setPositionMs(pos);
                          setIsPlaying(playing);
                          if (dur > 0 && Math.abs(dur - currentTrack.durationMs) > 2000) {
                            setTracks((prev) =>
                              prev.map((t) =>
                                t.id === currentTrack.id ? { ...t, durationMs: dur } : t,
                              ),
                            );
                          }
                        }}
                        onEnded={() => nextTrackRef.current()}
                        onFallback={() => setIsPlaying(false)}
                      />
                    </div>
                    {currentTrack.coverUrl ? (
                      <img decoding="async"
                        src={currentTrack.coverUrl}
                        alt={currentTrack.title}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-transparent">
                        <div className="flex h-28 w-28 items-center justify-center rounded-full border-4 border-[#d4af6a]/70">
                          <div className="h-8 w-8 rounded-full bg-[#fae8b8]" />
                        </div>
                        <span className="text-xs uppercase tracking-[0.25em] text-[#9e8e70]">
                          C.M.P
                        </span>
                      </div>
                    )}
                  </>
                ) : currentTrack.audioUrl.startsWith("embed:") ? (
                  <iframe
                    src={currentTrack.audioUrl.slice(6)}
                    title={currentTrack.title}
                    allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
                    className="h-full w-full border-0"
                  />
                ) : currentTrack.coverUrl ? (
                  <img decoding="async"
                    src={currentTrack.coverUrl}
                    alt={currentTrack.title}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-transparent">
                    <div className="flex h-28 w-28 items-center justify-center rounded-full border-4 border-[#d4af6a]/70">
                      <div className="h-8 w-8 rounded-full bg-[#fae8b8]" />
                    </div>
                    <span className="text-xs uppercase tracking-[0.25em] text-[#9e8e70]">C.M.P</span>
                  </div>
                )}
              </div>

              <div className="w-full max-w-[340px] text-center">
                <h1 className="truncate text-2xl font-bold text-[#f4eee2]">{currentTrack.title}</h1>
                <button
                  type="button"
                  onClick={() => {
                    const localSongs = tracks.filter(
                      (t) => t.artist.toLowerCase() === currentTrack.artist.toLowerCase(),
                    );
                    setArtistProfile({
                      id: 0,
                      name: currentTrack.artist,
                      genre: "Исполнитель",
                      coverUrl: currentTrack.coverUrl || "",
                      songs: localSongs,
                      releases: [],
                      loading: false,
                    });
                    setView("artist");
                  }}
                  className="mt-1 max-w-full truncate text-sm text-[#9e8e70] underline decoration-[#d4af6a]/30 hover:text-[#fae8b8]"
                >
                  {currentTrack.artist}
                </button>
                <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                  <button
                    onClick={() => toggleFollowArtist(currentTrack.artist)}
                    className="rounded-full border border-[#d4af6a]/40 bg-[#14110d] px-4 py-1 text-xs text-[#fae8b8] hover:border-[#fae8b8]"
                  >
                    {isCurrentArtistFollowed ? "В подписках ✓" : "+ Подписаться"}
                  </button>
                </div>
              </div>
            </div>

            <div className="flex min-h-[420px] flex-col">
              <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-[#d4af6a]/20">
                <div className="flex flex-wrap gap-5">
                  <button
                    onClick={() => setRightTab("lyrics")}
                    className={`border-b-2 pb-3 text-xs font-bold uppercase tracking-widest transition ${
                      rightTab === "lyrics"
                        ? "border-[#fae8b8] text-[#fae8b8]"
                        : "border-transparent text-[#9e8e70] hover:text-[#f4eee2]"
                    }`}
                  >
                    Текст
                  </button>
                  <button
                    onClick={() => setRightTab("queue")}
                    className={`border-b-2 pb-3 text-xs font-bold uppercase tracking-widest transition ${
                      rightTab === "queue"
                        ? "border-[#fae8b8] text-[#fae8b8]"
                        : "border-transparent text-[#9e8e70] hover:text-[#f4eee2]"
                    }`}
                  >
                    Далее ({queueTracks.length})
                  </button>
                  <button
                    onClick={() => setRightTab("similar")}
                    className={`border-b-2 pb-3 text-xs font-bold uppercase tracking-widest transition ${
                      rightTab === "similar"
                        ? "border-[#fae8b8] text-[#fae8b8]"
                        : "border-transparent text-[#9e8e70] hover:text-[#f4eee2]"
                    }`}
                  >
                    Похожие
                  </button>
                  <button
                    onClick={() => setRightTab("comments")}
                    className={`border-b-2 pb-3 text-xs font-bold uppercase tracking-widest transition ${
                      rightTab === "comments"
                        ? "border-[#fae8b8] text-[#fae8b8]"
                        : "border-transparent text-[#9e8e70] hover:text-[#f4eee2]"
                    }`}
                  >
                    Комментарии
                  </button>
                </div>

                {rightTab === "lyrics" && (
                  <div className="flex flex-wrap items-center gap-2 pb-2">
                    <button
                      onClick={handleExportCard}
                      disabled={selectedIndices.length === 0}
                      className="rounded-full bg-gradient-to-r from-[#fae8b8] via-[#d4af6a] to-[#a8823c] px-3.5 py-1 text-[11px] font-bold text-[#0a0907] disabled:opacity-40"
                    >
                      Карточка ({selectedIndices.length}/4)
                    </button>
                    <button
                      onClick={() => void runLyricsLookup(currentTrack)}
                      disabled={searchingLyrics}
                      className="rounded-full border border-[#d4af6a]/40 bg-[#18140d] px-3 py-1 text-[11px] text-[#fae8b8] disabled:opacity-50"
                    >
                      {searchingLyrics ? "Ищу..." : "Найти текст"}
                    </button>
                    <button
                      onClick={openLyricsEditor}
                      className="rounded-full border border-[#d4af6a]/25 px-3 py-1 text-[11px] text-[#d4af6a] hover:border-[#fae8b8]"
                    >
                      {lyrics.length > 0 ? "Изменить" : "+ Вручную"}
                    </button>
                  </div>
                )}
              </div>

              {rightTab === "similar" ? (
                similarLoading ? (
                  <p className="py-10 text-center text-xs text-[#9e8e70]">Ищу похожие треки...</p>
                ) : similarTracks.length === 0 ? (
                  <p className="py-10 text-center text-xs text-[#9e8e70]">
                    Похожие треки не найдены
                  </p>
                ) : (
                  <div className="space-y-1.5 overflow-y-auto">
                    {similarTracks.map((track) => (
                      <button
                        key={track.id}
                        type="button"
                        onClick={() => void playArtistSong(track)}
                        className="flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition hover:bg-[#14110c]"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <img loading="lazy" decoding="async"
                            src={track.coverUrl}
                            alt={track.title}
                            className="h-11 w-11 shrink-0 rounded-lg object-cover"
                          />
                          <div className="min-w-0">
                            <div className="truncate text-sm font-semibold text-[#f4eee2]">
                              {track.title}
                            </div>
                            <div className="truncate text-xs text-[#9e8e70]">{track.artist}</div>
                          </div>
                        </div>
                        <span className="shrink-0 text-xs text-[#9e8e70]">
                          {formatTime(track.durationMs)}
                        </span>
                      </button>
                    ))}
                  </div>
                )
              ) : rightTab === "comments" ? (
                commentsLoading ? (
                  <p className="py-10 text-center text-xs text-[#9e8e70]">Загружаю комментарии...</p>
                ) : (
                  <div className="space-y-3 overflow-y-auto pr-1">
                    {comments.length > 0 ? (
                      comments.map((c) => (
                        <div
                          key={c.id}
                          className="rounded-xl border border-[#d4af6a]/20 bg-[#120e09] p-3.5"
                        >
                          <div className="mb-1 flex items-center justify-between gap-2 text-[11px]">
                            <span className="font-semibold text-[#fae8b8]">{c.author}</span>
                            <span className="text-[#9e8e70]">
                              {c.source} · ♥ {c.likes}
                            </span>
                          </div>
                          <p className="text-xs leading-relaxed text-[#f4eee2]/90">{c.text}</p>
                        </div>
                      ))
                    ) : (
                      <div className="rounded-2xl border border-dashed border-[#d4af6a]/25 p-6 text-center text-xs text-[#9e8e70]">
                        <p className="mb-3 leading-relaxed">
                          {commentsReason === "no_key"
                            ? "Чтобы подтягивать ветку комментариев YouTube прямо сюда, добавь YOUTUBE_API_KEY в переменные Vercel. У Spotify открытого API комментариев нет."
                            : "Комментарии для этого трека сейчас недоступны."}
                        </p>
                        <a
                          href={
                            "https://www." +
                            "youtube.com" +
                            encodeURIComponent(currentTrack.artist + " " + currentTrack.title)
                          }
                          target="_blank"
                          rel="noreferrer"
                          className="inline-block rounded-full border border-[#d4af6a]/45 bg-[#19140c] px-4 py-1.5 text-xs font-medium text-[#fae8b8] hover:border-[#fae8b8]"
                        >
                          Открыть обсуждение на YouTube
                        </a>
                      </div>
                    )}
                  </div>
                )
              ) : rightTab === "queue" ? (
                <div className="space-y-1.5 overflow-y-auto">
                  {queueTracks.map((track) => {
                    const active = track.id === currentTrack.id;
                    return (
                      <button
                        key={track.id}
                        onClick={() => void playArtistSong(track)}
                        className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition ${
                          active ? "bg-[#1c160e] text-[#fae8b8]" : "hover:bg-[#14110c]"
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          {track.coverUrl ? (
                            <img loading="lazy" decoding="async"
                              src={track.coverUrl}
                              alt={track.title}
                              className="h-11 w-11 shrink-0 rounded-lg object-cover"
                            />
                          ) : (
                            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-[#16130e] text-xs text-[#d4af6a]">
                              ♪
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="truncate text-sm font-semibold">{track.title}</div>
                            <div className="truncate text-xs text-[#9e8e70]">{track.artist}</div>
                          </div>
                        </div>
                        <span className="shrink-0 text-xs text-[#9e8e70]">
                          {formatTime(track.durationMs)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <>
                  {searchStatus && (
                    <p className="mb-3 text-xs text-[#d4af6a]/85">{searchStatus}</p>
                  )}

                  {editingLyrics ? (
                    <div className="space-y-3">
                      <textarea
                        value={draftLyrics}
                        onChange={(e) => setDraftLyrics(e.target.value)}
                        rows={11}
                        placeholder={"Вставь обычный текст построчно или .lrc с таймкодами [00:12.00]"}
                        className="w-full rounded-2xl border border-[#d4af6a]/35 bg-[#0c0a07] p-4 text-sm text-[#f4eee2] outline-none focus:border-[#fae8b8]"
                      />
                      <div className="flex gap-2">
                        <button
                          onClick={saveLyricsEditor}
                          className="rounded-full bg-[#d4af6a] px-4 py-1.5 text-xs font-bold text-[#0a0907]"
                        >
                          Сохранить
                        </button>
                        <button
                          onClick={() => setEditingLyrics(false)}
                          className="rounded-full border border-[#d4af6a]/30 px-4 py-1.5 text-xs text-[#9e8e70]"
                        >
                          Отмена
                        </button>
                      </div>
                    </div>
                  ) : lyrics.length === 0 ? (
                    <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-[#d4af6a]/25 p-8 text-center">
                      <p className="mb-4 text-sm text-[#9e8e70]">
                        Текст для этого трека ещё не загружен.
                      </p>
                      <div className="flex gap-3">
                        <button
                          onClick={() => void runLyricsLookup(currentTrack)}
                          className="rounded-full bg-[#d4af6a] px-4 py-2 text-xs font-bold text-[#0a0907]"
                        >
                          Найти автоматически
                        </button>
                        <button
                          onClick={openLyricsEditor}
                          className="rounded-full border border-[#d4af6a]/50 bg-[#14110d] px-4 py-2 text-xs font-medium text-[#fae8b8]"
                        >
                          Вставить вручную
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-3.5 overflow-y-auto pr-1">
                      {lyrics.map((line, idx) => {
                        const isCurrent = idx === activeLyricIdx;
                        const isPicked = selectedIndices.includes(idx);
                        return (
                          <div
                            key={`${line.timeMs}-${idx}`}
                            className="flex items-center justify-between gap-4"
                          >
                            <button
                              onClick={() => {
                                setPositionMs(line.timeMs);
                                void engineRef.current?.seek(line.timeMs);
                                pushSync(currentTrack, line.timeMs, true);
                              }}
                              className={`text-left text-lg font-bold transition md:text-2xl ${
                                isCurrent
                                  ? "text-[#fae8b8]"
                                  : isPicked
                                    ? "text-[#d4af6a]"
                                    : "text-[#f4eee2]/65 hover:text-[#f4eee2]/80"
                              }`}
                            >
                              {line.text}
                            </button>

                            <button
                              onClick={() => toggleCardLine(idx)}
                              className={`shrink-0 rounded-full border px-3 py-1 text-[11px] transition ${
                                isPicked
                                  ? "border-[#fae8b8] bg-[#d4af6a]/20 text-[#fae8b8]"
                                  : "border-[#d4af6a]/25 text-[#9e8e70] hover:border-[#d4af6a]/60"
                              }`}
                            >
                              {isPicked ? "В карточке" : "+"}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </>
              )}
            </div>
          </main>
        )}
      </div>

      <footer className="fixed right-0 bottom-[calc(58px+env(safe-area-inset-bottom))] left-0 z-30 bg-[#090806]/95 backdrop-blur-md md:bottom-0">
        <div className="relative h-1 w-full bg-[#241f16]">
          <div
            className="h-full bg-gradient-to-r from-[#d4af6a] to-[#fae8b8]"
            style={{ width: `${progressPct}%` }}
          />
          <input
            type="range"
            min={0}
            max={durationMs || 1}
            value={Math.min(positionMs, durationMs || 1)}
            onChange={(e) => {
              const next = Number(e.target.value);
              setPositionMs(next);
              if (currentTrack && extractYtVideoId(currentTrack.audioUrl)) {
                setYtCmd({ seq: Date.now(), type: "seek", posMs: next });
              } else {
                void engineRef.current?.seek(next);
              }
              if (currentTrack) pushSync(currentTrack, next, true);
            }}
            aria-label="Перемотка"
            className="absolute -top-2 right-0 left-0 h-5 w-full cursor-pointer opacity-0"
          />
        </div>

        <div className="mx-auto grid min-h-[60px] max-w-none grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-3 py-2 md:min-h-[84px] md:grid-cols-3 md:gap-4 md:px-6 md:py-4">
          <div className="order-2 flex items-center gap-2 md:order-1 md:gap-3">
            <button
              type="button"
              onClick={() => stepTrack(-1)}
              className="hidden h-10 w-10 items-center justify-center rounded-full border border-[#d4af6a]/35 bg-[#15110a] text-[#fae8b8] transition hover:border-[#fae8b8] hover:bg-[#221a0e] md:flex"
              title="Предыдущий"
              aria-label="Предыдущий трек"
            >
              <svg viewBox="0 0 24 24" className="h-4 w-4 fill-current">
                <path d="M6 5h2.5v14H6V5zm4 7 9.5-7v14L10 12z" />
              </svg>
            </button>
            <button
              type="button"
              onClick={() => void togglePlay()}
              disabled={!currentTrack}
              className="rounded-full bg-[#fae8b8] px-4 py-2 text-xs font-bold text-[#0a0907] shadow-[0_0_20px_rgba(247,201,72,0.3)] disabled:opacity-40 md:px-6 md:py-2.5 md:text-sm"
            >
              {isPlaying ? "Пауза" : "Играть"}
            </button>
            <button
              type="button"
              onClick={() => stepTrack(1)}
              className="flex h-10 w-10 items-center justify-center rounded-full border border-[#d4af6a]/35 bg-[#15110a] text-[#fae8b8] transition hover:border-[#fae8b8] hover:bg-[#221a0e]"
              title="Следующий"
              aria-label="Следующий трек"
            >
              <svg viewBox="0 0 24 24" className="h-4 w-4 fill-current">
                <path d="M15.5 5H18v14h-2.5V5zM4.5 19V5L14 12l-9.5 7z" />
              </svg>
            </button>
            <button
              type="button"
              onClick={() => setSheetOpen(true)}
              disabled={!currentTrack}
              aria-label="Развернуть плеер"
              title="Развернуть плеер"
              className="hidden h-10 w-10 items-center justify-center rounded-full border border-[#d4af6a]/45 bg-[#19140c] text-base text-[#fae8b8] hover:border-[#fae8b8] disabled:opacity-40 md:flex"
            >
              ⌃
            </button>
            <span className="hidden text-xs tabular-nums text-[#9e8e70] sm:inline">
              {formatTime(positionMs)} / {formatTime(durationMs)}
            </span>
          </div>

          <button
            onClick={() => { if (currentTrack) setSheetOpen(true); }}
            className="order-1 flex min-w-0 items-center justify-start gap-2.5 text-left md:order-2 md:justify-center md:gap-3"
          >
            {currentTrack?.coverUrl && (
              <img decoding="async"
                src={currentTrack.coverUrl}
                alt={currentTrack.title}
                className="h-9 w-9 shrink-0 rounded-md object-cover md:h-10 md:w-10"
              />
            )}
            <div className="min-w-0 text-left">
              <div className="truncate text-sm font-semibold text-[#f4eee2]">
                {currentTrack?.title ?? "Трек не выбран"}
              </div>
              <div className="truncate text-xs text-[#9e8e70]">
                {currentTrack?.artist ?? "C.M.P Music"}
              </div>
            </div>
          </button>

          <div className="hidden items-center justify-end gap-3 md:flex">
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={volume}
              onChange={(e) => {
                const v = Number(e.target.value);
                setVolume(v);
                engineRef.current?.setVolume(v);
              }}
              aria-label="Громкость"
              className="hidden w-24 accent-[#d4af6a] sm:block"
            />
          </div>
        </div>
      </footer>

      <nav
        aria-label="Навигация"
        className="fixed right-0 bottom-0 left-0 z-40 border-t border-[#d4af6a]/20 bg-[#0a0906]/97 backdrop-blur-md md:hidden"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <div className="grid h-[58px] grid-cols-3">
          <button
            type="button"
            onClick={() => {
              setMobileTab("home");
              setView("home");
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
            aria-current={mobileTab === "home" && view !== "player" ? "page" : undefined}
            className={`flex flex-col items-center justify-center gap-1 text-[10px] font-medium transition ${
              mobileTab === "home" && view !== "player"
                ? "text-[#fae8b8]"
                : "text-[#9e8e70] active:text-[#f4eee2]"
            }`}
          >
            <svg viewBox="0 0 24 24" className="h-[22px] w-[22px] fill-current" aria-hidden="true">
              <path d="M12 3.2 3 10.4V21h6.3v-6.2h5.4V21H21V10.4L12 3.2z" />
            </svg>
            Главная
          </button>
          <button
            type="button"
            onClick={() => {
              setMobileTab("library");
              setView("home");
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
            aria-current={mobileTab === "library" && view !== "player" ? "page" : undefined}
            className={`flex flex-col items-center justify-center gap-1 text-[10px] font-medium transition ${
              mobileTab === "library" && view !== "player"
                ? "text-[#fae8b8]"
                : "text-[#9e8e70] active:text-[#f4eee2]"
            }`}
          >
            <svg viewBox="0 0 24 24" className="h-[22px] w-[22px] fill-current" aria-hidden="true">
              <path d="M4 4.5h11.5v2H4v-2zm0 4.25h11.5v2H4v-2zm0 4.25h7.5v2H4v-2zM19.5 4v10.2a2.7 2.7 0 1 1-2-2.6V6.6l-3 .7V5.2l5-1.2z" />
            </svg>
            Библиотека
          </button>
          <button
            type="button"
            onClick={() => setProfileModalOpen(true)}
            aria-current={profileModalOpen ? "page" : undefined}
            className={`flex flex-col items-center justify-center gap-1 text-[10px] font-medium transition ${
              profileModalOpen ? "text-[#fae8b8]" : "text-[#9e8e70] active:text-[#f4eee2]"
            }`}
          >
            <svg viewBox="0 0 24 24" className="h-[22px] w-[22px] fill-current" aria-hidden="true">
              <path d="M12 12.2a4.1 4.1 0 1 0 0-8.2 4.1 4.1 0 0 0 0 8.2zm0 1.9c-4 0-7.4 2.2-7.4 4.9v.8h14.8V19c0-2.7-3.4-4.9-7.4-4.9z" />
            </svg>
            Профиль
          </button>
        </div>
      </nav>

      <div
        id="cmp-mobile-deep-search-fab"
        style={{ position: "fixed", left: 10, bottom: 196, zIndex: 45 }}
        className="md:hidden"
      >
        <DeepSearchModal
          label="Поиск+"
          onPlayTrack={(t: Track) => void playArtistSong(t)}
          buttonClassName="rounded-full border border-[#d4af6a]/65 bg-[#120e08]/95 px-3.5 py-2 text-xs font-semibold text-[#fae8b8] shadow-lg backdrop-blur"
        />
      </div>
      {/* Скрытый хост YouTube-плеера для embed-фолбэка: звук идёт отсюда,
          пока интерфейсом служит полноэкранный плеер-шит. */}
      {currentTrack && extractYtVideoId(currentTrack.audioUrl) && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed right-0 bottom-0 h-[90px] w-[160px] overflow-hidden opacity-0"
          style={{ zIndex: 1 }}
        >
          <YouTubeFullPlayer
            videoId={extractYtVideoId(currentTrack.audioUrl)!}
            volume={volume}
            command={ytCmd}
            onProgress={(pos, dur, playing) => {
              setPositionMs(pos);
              setIsPlaying(playing);
              if (dur > 0 && currentTrack.durationMs && Math.abs(dur - currentTrack.durationMs) > 2000) {
                setTracks((prev) =>
                  prev.map((t) => (t.id === currentTrack.id ? { ...t, durationMs: dur } : t)),
                );
              }
            }}
            onEnded={() => nextTrackRef.current()}
            onFallback={() => setIsPlaying(false)}
          />
        </div>
      )}
      <YtmPlayerSheet
        open={sheetOpen}
        track={currentTrack}
        isPlaying={isPlaying}
        positionMs={positionMs}
        durationMs={durationMs}
        queue={queueTracks}
        similar={similarTracks.length > 0 ? similarTracks : recommendedTracks}
        shuffle={shuffleOn}
        repeatMode={repeatMode}
        onClose={() => setSheetOpen(false)}
        onTogglePlay={() => void togglePlay()}
        onPrev={() => stepTrack(-1)}
        onNext={() => stepTrack(1)}
        onSeek={(next) => {
          setPositionMs(next);
          if (currentTrack && extractYtVideoId(currentTrack.audioUrl)) {
            setYtCmd({ seq: Date.now(), type: "seek", posMs: next });
          } else {
            void engineRef.current?.seek(next);
          }
        }}
        onToggleShuffle={() => setShuffleOn((v) => !v)}
        onCycleRepeat={() =>
          setRepeatMode((m) => (m === "off" ? "all" : m === "all" ? "one" : "off"))
        }
        onSelectTrack={(t: Track) => void playArtistSong(t)}
        onOpenArtist={(artistName: string) => {
          const localSongs = tracks.filter(
            (t) => t.artist.toLowerCase() === artistName.toLowerCase(),
          );
          setArtistProfile({
            id: 0,
            name: artistName,
            genre: "Исполнитель",
            coverUrl: currentTrack?.coverUrl || "",
            songs: localSongs,
            releases: [],
            loading: false,
          });
          setView("artist");
        }}
      />
    </div>
  );
}