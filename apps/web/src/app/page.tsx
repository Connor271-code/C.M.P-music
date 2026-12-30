"use client";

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
import {
  fetchCloudTracks,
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

  const [tracks, setTracks] = useState<Track[]>([]);
  const [activeTrackId, setActiveTrackId] = useState<string>("");
  const [isPlaying, setIsPlaying] = useState(false);
  const [positionMs, setPositionMs] = useState(0);
  const [volume, setVolume] = useState(0.75);
  const [searchQuery, setSearchQuery] = useState("");
  const [rightTab, setRightTab] = useState<"lyrics" | "queue">("lyrics");
  const [selectedIndices, setSelectedIndices] = useState<number[]>([]);
  const [editingLyrics, setEditingLyrics] = useState(false);
  const [draftLyrics, setDraftLyrics] = useState("");
  const [searchingLyrics, setSearchingLyrics] = useState(false);
  const [searchStatus, setSearchStatus] = useState("");
  const [remoteSync, setRemoteSync] = useState<SyncSnapshot | null>(null);
  const [syncNotice, setSyncNotice] = useState("");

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

  function pushSync(track: Track, posMs: number, force = false) {
    const now = Date.now();
    if (!force && now - lastPushRef.current < 2_000) return;
    if (!deviceRef.current.id) return;
    lastPushRef.current = now;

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
    const engine = createWebAudioEngine();
    engine.setVolume(volume);
    engineRef.current = engine;

    const offTime = engine.onTimeUpdate((ms) => setPositionMs(ms));
    const offEnd = engine.onEnded(() => setIsPlaying(false));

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

        void fetchCloudTracks().then((cloudTracks) => {
      if (cloudTracks.length > 0) {
        setTracks((prev) => {
          const existing = new Set(prev.map((t) => makeTrackKey(t.title, t.artist)));
          const fresh = cloudTracks.filter((t) => !existing.has(makeTrackKey(t.title, t.artist)));
          return [...prev, ...fresh];
        });
        setActiveTrackId((cur) => cur || cloudTracks[0].id);
      }
    });
    void poll();
    const timer = window.setInterval(() => void poll(), 3_000);

    return () => {
      offTime();
      offEnd();
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (currentTrack && isPlaying) {
      pushSync(currentTrack, positionMs, false);
    }
  }, [currentTrack, isPlaying, positionMs]);

  async function selectTrack(track: Track, startAtMs = 0) {
    setActiveTrackId(track.id);
    setPositionMs(startAtMs);
    setEditingLyrics(false);
    setSearchStatus("");
    const parsed = parseLrc(track.lrcRaw ?? "");
    setSelectedIndices(parsed.slice(0, 4).map((_, i) => i));

    if (track.audioUrl && engineRef.current) {
            const playableUrl = await resolveCachedAudioUrl(track.audioUrl);
      await engineRef.current.load({ ...track, audioUrl: playableUrl }, true);
      if (startAtMs > 0) {
        await engineRef.current.seek(startAtMs);
      }
      setIsPlaying(true);
      pushSync(track, startAtMs, true);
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
      await selectTrack(match, remoteSync.positionMs);
      setRemoteSync(null);
    } else {
      pendingResumeRef.current = remoteSync;
      setSyncNotice(
        `Добавь файл «${remoteSync.title}» через «+ MP3 / LRC» — перемотаю сразу на ${formatTime(remoteSync.positionMs)}.`,
      );
    }
  }

  function stepTrack(delta: number) {
    if (!currentTrack || tracks.length <= 1) return;
    const idx = tracks.findIndex((t) => t.id === currentTrack.id);
    const nextIdx = (idx + delta + tracks.length) % tracks.length;
    void selectTrack(tracks[nextIdx]);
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
    if (!currentTrack?.audioUrl || !engineRef.current) return;
    if (isPlaying) {
      await engineRef.current.pause();
      setIsPlaying(false);
      pushSync(currentTrack, positionMs, true);
    } else {
      await engineRef.current.play();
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
      await selectTrack(matchedAdded, pending.positionMs);
      if (!matchedAdded.lrcRaw) await runLyricsLookup(matchedAdded);
      return;
    }

    await selectTrack(added[0], 0);
    if (!added[0].lrcRaw) {
      await runLyricsLookup(added[0]);
    }
  }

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

  return (
    <div className="flex min-h-screen flex-col bg-[#050504] pb-24 text-[#f4eee2]">
      <header className="sticky top-0 z-20 flex items-center justify-between gap-4 border-b border-[#d4af6a]/15 bg-[#070605]/90 px-5 py-3 backdrop-blur-md">
        <div className="flex shrink-0 items-center gap-3">
          <img
            src="/cmp-avatar.png"
            alt="C.M.P Connor Morris audio"
            className="h-10 w-10 rounded-full border border-[#d4af6a]/70 object-cover"
          />
          <div className="leading-tight">
            <div className="text-sm font-bold tracking-wider text-[#fae8b8]">C.M.P Music</div>
            <div className="text-[11px] text-[#9e8e70]">сделано с душой для своих</div>
          </div>
        </div>

        <input
          type="search"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Поиск треков и исполнителей"
          className="hidden w-full max-w-md rounded-full border border-[#d4af6a]/20 bg-[#12100c] px-4 py-2 text-xs text-[#f4eee2] placeholder-[#9e8e70]/70 outline-none focus:border-[#d4af6a]/60 sm:block"
        />

        <div className="flex shrink-0 items-center gap-2.5">
          <label className="cursor-pointer rounded-full border border-[#d4af6a]/35 bg-[#14110d] px-3.5 py-2 text-xs font-medium text-[#f4eee2] hover:border-[#fae8b8]">
            + MP3 / LRC
            <input
              type="file"
              accept="audio/*,.lrc"
              multiple
              className="hidden"
              onChange={(e) => void handleLocalFiles(e.target.files)}
            />
          </label>
          <button
            onClick={handleExportCard}
            disabled={!currentTrack || selectedIndices.length === 0}
            className="rounded-full bg-gradient-to-r from-[#fae8b8] via-[#d4af6a] to-[#a8823c] px-4 py-2 text-xs font-bold text-[#0a0907] disabled:opacity-40"
          >
            Карточка ({selectedIndices.length}/4)
          </button>
        </div>
      </header>

      {/* Баннер продолжения прослушивания с другого устройства */}
      {remoteSync && (
        <div className="mx-auto mt-3 w-full max-w-[1440px] px-4">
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
        <div className="mx-auto mt-2 w-full max-w-[1440px] px-4 text-xs text-[#d4af6a]">
          {syncNotice}
        </div>
      )}

      <div className="mx-auto grid w-full max-w-[1440px] flex-1 gap-4 p-4 lg:grid-cols-[260px_1fr]">
        <aside className="hidden flex-col rounded-2xl border border-[#d4af6a]/15 bg-[#0b0a08] p-3 lg:flex">
          <div className="mb-3 px-2 pt-1 text-[11px] font-semibold uppercase tracking-widest text-[#9e8e70]">
            Медиатека
          </div>
          {filteredTracks.length === 0 ? (
            <p className="px-2 text-xs text-[#9e8e70]/75">
              Пока пусто — нажми «+ MP3 / LRC» сверху.
            </p>
          ) : (
            <div className="space-y-1 overflow-y-auto">
              {filteredTracks.map((track) => {
                const active = track.id === currentTrack?.id;
                return (
                  <button
                    key={track.id}
                    onClick={() => void selectTrack(track)}
                    className={`flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition ${
                      active ? "bg-[#1b160e] text-[#fae8b8]" : "hover:bg-[#14110c]"
                    }`}
                  >
                    {track.coverUrl ? (
                      <img
                        src={track.coverUrl}
                        alt={track.title}
                        className="h-10 w-10 shrink-0 rounded-md object-cover"
                      />
                    ) : (
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-[#16130e] text-xs text-[#d4af6a]">
                        ♪
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium">{track.title}</div>
                      <div className="truncate text-xs text-[#9e8e70]">{track.artist}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </aside>

        {!currentTrack ? (
          <main className="flex flex-col items-center justify-center gap-4 rounded-2xl border border-[#d4af6a]/15 bg-[radial-gradient(circle_at_50%_40%,#221b11,#080706_68%)] p-10 text-center">
            <div className="flex h-24 w-24 items-center justify-center rounded-full border-4 border-[#d4af6a]/65">
              <div className="h-7 w-7 rounded-full bg-[#fae8b8]" />
            </div>
            <h1 className="text-2xl font-bold text-[#fae8b8]">C.M.P Music</h1>
            <p className="max-w-sm text-sm text-[#9e8e70]">
              Закинь MP3-файл (и при желании .LRC) — обложка, текст и позиция между ПК и телефоном подхватятся автоматически.
            </p>
            <label className="cursor-pointer rounded-full bg-gradient-to-r from-[#fae8b8] via-[#d4af6a] to-[#a8823c] px-6 py-2.5 text-xs font-bold text-[#0a0907]">
              Выбрать MP3
              <input
                type="file"
                accept="audio/*,.lrc"
                multiple
                className="hidden"
                onChange={(e) => void handleLocalFiles(e.target.files)}
              />
            </label>
          </main>
        ) : (
          <main className="grid gap-6 rounded-2xl border border-[#d4af6a]/15 bg-[radial-gradient(circle_at_24%_38%,#221b11,#080706_68%)] p-6 md:grid-cols-[minmax(260px,400px)_1fr] md:p-8">
            <div className="flex flex-col items-center justify-center gap-5">
              <div className="aspect-square w-full max-w-[360px] overflow-hidden rounded-2xl border border-[#d4af6a]/30 bg-[#12100c] shadow-[0_24px_70px_rgba(0,0,0,0.75)]">
                {currentTrack.coverUrl ? (
                  <img
                    src={currentTrack.coverUrl}
                    alt={currentTrack.title}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-[radial-gradient(circle,#241d12,#0d0b08)]">
                    <div className="flex h-28 w-28 items-center justify-center rounded-full border-4 border-[#d4af6a]/70">
                      <div className="h-8 w-8 rounded-full bg-[#fae8b8]" />
                    </div>
                    <span className="text-xs uppercase tracking-[0.25em] text-[#9e8e70]">C.M.P</span>
                  </div>
                )}
              </div>

              <div className="w-full max-w-[360px] text-center">
                <h1 className="truncate text-2xl font-bold text-[#f4eee2]">{currentTrack.title}</h1>
                <p className="mt-1 truncate text-sm text-[#9e8e70]">{currentTrack.artist}</p>
              </div>
            </div>

            <div className="flex min-h-[420px] flex-col">
              <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-[#d4af6a]/20">
                <div className="flex gap-6">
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
                    Далее ({filteredTracks.length})
                  </button>
                </div>

                {rightTab === "lyrics" && (
                  <div className="flex items-center gap-2 pb-2">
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

              {rightTab === "queue" ? (
                <div className="space-y-1.5 overflow-y-auto">
                  {filteredTracks.map((track) => {
                    const active = track.id === currentTrack.id;
                    return (
                      <button
                        key={track.id}
                        onClick={() => void selectTrack(track)}
                        className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition ${
                          active ? "bg-[#1c160e] text-[#fae8b8]" : "hover:bg-[#14110c]"
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          {track.coverUrl ? (
                            <img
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
                                    : "text-[#f4eee2]/40 hover:text-[#f4eee2]/80"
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

      <footer className="fixed right-0 bottom-0 left-0 z-30 bg-[#090806]/95 backdrop-blur-md">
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
              void engineRef.current?.seek(next);
              if (currentTrack) pushSync(currentTrack, next, true);
            }}
            aria-label="Перемотка"
            className="absolute -top-2 right-0 left-0 h-5 w-full cursor-pointer opacity-0"
          />
        </div>

        <div className="mx-auto grid max-w-[1440px] grid-cols-3 items-center gap-4 px-5 py-3">
          <div className="flex items-center gap-3">
            <button
              onClick={() => stepTrack(-1)}
              className="rounded-full px-2 py-1 text-sm text-[#d4af6a] hover:bg-[#1a150e]"
              title="Предыдущий"
            >
              ‹
            </button>
            <button
              onClick={() => void togglePlay()}
              disabled={!currentTrack}
              className="rounded-full bg-[#fae8b8] px-5 py-2 text-xs font-bold text-[#0a0907] disabled:opacity-40"
            >
              {isPlaying ? "Пауза" : "Играть"}
            </button>
            <button
              onClick={() => stepTrack(1)}
              className="rounded-full px-2 py-1 text-sm text-[#d4af6a] hover:bg-[#1a150e]"
              title="Следующий"
            >
              ›
            </button>
            <span className="hidden text-[11px] tabular-nums text-[#9e8e70] sm:inline">
              {formatTime(positionMs)} / {formatTime(durationMs)}
            </span>
          </div>

          <button
            onClick={() => currentTrack && setView(view === "home" ? "player" : "home")}
            className="flex min-w-0 items-center justify-center gap-3 text-left"
          >
            {currentTrack?.coverUrl && (
              <img
                src={currentTrack.coverUrl}
                alt={currentTrack.title}
                className="hidden h-10 w-10 shrink-0 rounded-md object-cover sm:block"
              />
            )}
            <div className="min-w-0 text-center sm:text-left">
              <div className="truncate text-sm font-semibold text-[#f4eee2]">
                {currentTrack?.title ?? "Трек не выбран"}
              </div>
              <div className="truncate text-xs text-[#9e8e70]">
                {currentTrack?.artist ?? "C.M.P Music"}
              </div>
            </div>
          </button>

          <div className="flex items-center justify-end gap-3">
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
    </div>
  );
}