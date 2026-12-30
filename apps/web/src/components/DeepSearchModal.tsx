"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { Track } from "@cmp-music/player-core";

type SourceKind = "lyrics" | "catalog" | "youtube";

interface DeepHit {
  key: string;
  source: SourceKind;
  snippet?: string;
  track: Track;
}

interface DeepSearchModalProps {
  onPlayTrack: (track: Track) => void;
  label?: string;
  buttonClassName?: string;
}

function normKey(title: string, artist: string): string {
  return `${title.trim().toLowerCase()}::${artist.trim().toLowerCase()}`;
}

function extractLyricSnippet(raw: string, query: string): string {
  const clean = raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^\[\d{1,2}:\d{2}(?:[.:]\d{1,3})?\]\s*/, "").trim())
    .filter(Boolean);
  if (clean.length === 0) return "";
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 2);
  const hit = clean.find((line) => words.some((w) => line.toLowerCase().includes(w)));
  return (hit ?? clean[0]).slice(0, 90);
}

function formatDuration(ms: number): string {
  if (!ms || ms <= 0) return "";
  const sec = Math.floor(ms / 1000);
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
}

export function DeepSearchModal({ onPlayTrack, label = "Глубокий поиск", buttonClassName }: DeepSearchModalProps) {
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | SourceKind>("all");
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [hits, setHits] = useState<DeepHit[]>([]);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  async function runDeepSearch(e: React.FormEvent) {
    e.preventDefault();
    const q = query.trim();
    if (q.length < 2) return;

    setLoading(true);
    setSearched(true);
    setFilter("all");

    const itunesBase = "https://" + "itunes." + "apple.com" + "/search";
    const lrclibUrl = "https://" + "lrclib." + "net/api/search?q=" + encodeURIComponent(q);

    try {
      const [lrcRes, ruRes, usRes, ytRes] = await Promise.allSettled([
        fetch(lrclibUrl),
        fetch(
          `${itunesBase}?` +
            new URLSearchParams({
              term: q,
              media: "music",
              entity: "song",
              country: "RU",
              limit: "25",
            }).toString(),
        ),
        fetch(
          `${itunesBase}?` +
            new URLSearchParams({
              term: q,
              media: "music",
              entity: "song",
              country: "US",
              limit: "15",
            }).toString(),
        ),
        fetch(`/api/yt?q=${encodeURIComponent(q)}`, { cache: "no-store" }),
      ]);

      const collected: DeepHit[] = [];
      const seen = new Set<string>();

      const pushHit = (hit: DeepHit) => {
        if (!hit.track.title.trim()) return;
        if (seen.has(hit.key)) return;
        seen.add(hit.key);
        collected.push(hit);
      };

      if (lrcRes.status === "fulfilled" && lrcRes.value.ok) {
        const rows = (await lrcRes.value.json()) as Array<{
          id?: number;
          trackName?: string;
          artistName?: string;
          albumName?: string;
          duration?: number;
          syncedLyrics?: string;
          plainLyrics?: string;
        }>;
        for (const item of (Array.isArray(rows) ? rows : []).slice(0, 14)) {
          const title = (item.trackName ?? "").trim();
          const artist = (item.artistName ?? "").trim();
          if (!title || !artist) continue;
          const rawLyrics = item.syncedLyrics || item.plainLyrics || "";
          pushHit({
            key: normKey(title, artist),
            source: "lyrics",
            snippet: extractLyricSnippet(rawLyrics, q),
            track: {
              id: `ds-lrc-${item.id ?? Math.random()}`,
              title,
              artist,
              album: (item.albumName ?? "").trim(),
              durationMs: Math.round((item.duration ?? 180) * 1000),
              audioUrl: "",
              coverUrl: "",
              lrcRaw: rawLyrics,
            },
          });
        }
      }

      for (const catSettled of [ruRes, usRes]) {
        if (catSettled.status !== "fulfilled" || !catSettled.value.ok) continue;
        const data = (await catSettled.value.json()) as {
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
        for (const item of data.results ?? []) {
          const title = (item.trackName ?? "").trim();
          const artist = (item.artistName ?? "").trim();
          if (!title || !artist) continue;
          pushHit({
            key: normKey(title, artist),
            source: "catalog",
            snippet: item.collectionName ? `Релиз: ${item.collectionName.trim()}` : undefined,
            track: {
              id: `ds-cat-${item.trackId ?? Math.random()}`,
              title,
              artist,
              album: (item.collectionName ?? "").trim(),
              durationMs: item.trackTimeMillis ?? 180_000,
              audioUrl: item.previewUrl ?? "",
              coverUrl: (item.artworkUrl100 ?? "").replace("100x100bb", "600x600bb"),
            },
          });
        }
      }

      if (ytRes.status === "fulfilled" && ytRes.value.ok) {
        const yt = (await ytRes.value.json()) as {
          videoId?: string | null;
          title?: string;
          channel?: string;
          durationSec?: number;
        };
        if (yt.videoId) {
          const cleanChannel = (yt.channel ?? "YouTube Audio")
            .replace(/\s*-\s*Topic$/i, "")
            .trim();
          const cleanTitle = (yt.title ?? q).trim();
          const host = "www." + "youtube.com";
          pushHit({
            key: `yt::${yt.videoId}`,
            source: "youtube",
            snippet: yt.channel ? `Канал: ${yt.channel}` : "Найдено напрямую на YouTube",
            track: {
              id: `ds-yt-${yt.videoId}`,
              title: cleanTitle,
              artist: cleanChannel,
              album: "",
              durationMs: (yt.durationSec ?? 180) * 1000,
              audioUrl: `embed:https://${host}/embed/${yt.videoId}?autoplay=1#cmp_audio_v4`,
              coverUrl: `https://ytimg.com{yt.videoId}/hqdefault.jpg`,
            },
          });
        }
      }

      setHits(collected);
    } finally {
      setLoading(false);
    }
  }

  const visibleHits = useMemo(
    () => (filter === "all" ? hits : hits.filter((h) => h.source === filter)),
    [hits, filter],
  );

  const counts = useMemo(
    () => ({
      all: hits.length,
      lyrics: hits.filter((h) => h.source === "lyrics").length,
      catalog: hits.filter((h) => h.source === "catalog").length,
      youtube: hits.filter((h) => h.source === "youtube").length,
    }),
    [hits],
  );

  const sourceBadge: Record<SourceKind, string> = {
    lyrics: "По тексту",
    catalog: "Каталог",
    youtube: "YouTube",
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={buttonClassName ?? "rounded-full border border-[#d4af6a]/40 bg-[#18130b] px-3 py-1.5 text-xs font-medium text-[#fae8b8] transition hover:border-[#fae8b8]"}
      >
        {label}
      </button>

      {mounted &&
        open &&
        createPortal(
          <div
            onClick={() => setOpen(false)}
            className="cmp-modal-overlay flex items-center justify-center bg-black/80 p-3 backdrop-blur-sm md:p-6"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="flex max-h-[86vh] w-full max-w-2xl flex-col rounded-2xl border border-[#d4af6a]/45 bg-[#0e0b06] p-4 shadow-2xl md:p-5"
            >
              <div className="mb-3 flex items-center justify-between gap-2 border-b border-[#d4af6a]/20 pb-3">
                <div>
                  <h2 className="text-sm font-bold uppercase tracking-wider text-[#fae8b8]">
                    Глубокий поиск
                  </h2>
                  <p className="text-[11px] text-[#9e8e70]">
                    По строчке из текста (LRCLIB), каталогам RU/US и аудио YouTube
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="text-sm text-[#9e8e70] hover:text-[#f4eee2]"
                >
                  ✕
                </button>
              </div>

              <form onSubmit={(e) => void runDeepSearch(e)} className="flex gap-2">
                <input
                  type="text"
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Введи строчку из песни, редкий фит или название..."
                  className="min-w-0 flex-1 rounded-xl border border-[#d4af6a]/35 bg-[#080705] px-3.5 py-2.5 text-xs text-[#f4eee2] outline-none focus:border-[#fae8b8]"
                />
                <button
                  type="submit"
                  disabled={loading || query.trim().length < 2}
                  className="shrink-0 rounded-xl bg-gradient-to-r from-[#fae8b8] via-[#d4af6a] to-[#a8823c] px-4 py-2.5 text-xs font-bold text-[#0a0907] disabled:opacity-40"
                >
                  {loading ? "Ищу..." : "Найти"}
                </button>
              </form>

              {hits.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: "all", label: `Все (${counts.all})` },
                      { id: "lyrics", label: `По тексту (${counts.lyrics})` },
                      { id: "catalog", label: `Каталог (${counts.catalog})` },
                      { id: "youtube", label: `YouTube (${counts.youtube})` },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setFilter(tab.id)}
                      className={`rounded-full px-3 py-1 text-[11px] font-semibold transition ${
                        filter === tab.id
                          ? "bg-[#fae8b8] text-[#0a0907]"
                          : "border border-[#d4af6a]/25 text-[#9e8e70] hover:text-[#fae8b8]"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              )}

              <div className="mt-3 min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1">
                {loading ? (
                  <p className="py-10 text-center text-xs text-[#9e8e70]">
                    Сканирую тексты LRCLIB, каталоги RU/US и YouTube...
                  </p>
                ) : !searched ? (
                  <p className="py-10 text-center text-xs text-[#9e8e70]">
                    Напиши любые 2–4 слова из припева или редкое название — найду сразу по всем базам
                  </p>
                ) : visibleHits.length === 0 ? (
                  <p className="py-10 text-center text-xs text-[#9e8e70]">
                    По этому запросу ничего не нашлось — попробуй короче или без знаков препинания
                  </p>
                ) : (
                  visibleHits.map((hit) => (
                    <button
                      key={hit.key}
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        onPlayTrack(hit.track);
                      }}
                      className="flex w-full items-center justify-between gap-3 rounded-xl border border-transparent bg-[#130f09]/80 px-3 py-2.5 text-left transition hover:border-[#d4af6a]/40 hover:bg-[#1c160d]"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        {hit.track.coverUrl ? (
                          <img
                            src={hit.track.coverUrl}
                            alt={hit.track.title}
                            className="h-11 w-11 shrink-0 rounded-lg border border-[#d4af6a]/25 object-cover"
                          />
                        ) : (
                          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-[#d4af6a]/25 bg-[#1d170e] text-xs text-[#d4af6a]">
                            ♪
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold text-[#fff6dc]">
                            {hit.track.title}
                          </div>
                          <div className="truncate text-[11px] text-[#9e8e70]">
                            {hit.track.artist}
                          </div>
                          {hit.snippet && (
                            <div className="mt-0.5 truncate text-[10px] text-[#d4af6a]/85">
                              {hit.snippet}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <span className="rounded-full border border-[#d4af6a]/30 px-2 py-0.5 text-[9px] uppercase tracking-wider text-[#fae8b8]">
                          {sourceBadge[hit.source]}
                        </span>
                        <span className="text-[10px] tabular-nums text-[#9e8e70]">
                          {formatDuration(hit.track.durationMs)}
                        </span>
                      </div>
                    </button>
                  ))
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}