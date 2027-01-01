"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { Track } from "@cmp-music/player-core";

export interface UserPlaylist {
  id: string;
  name: string;
  tracks: Track[];
}

export interface NewReleaseItem {
  id: string;
  collectionId: number;
  artist: string;
  title: string;
  coverUrl: string;
  releaseDate: string;
  trackCount: number;
  kind: "Альбом" | "EP" | "Сингл";
}

interface LibraryHubProps {
  currentTrack: Track | null;
  followedArtists: string[];
  onPlayTrack: (track: Track) => void;
}

const PLAYLISTS_KEY = "cmp_playlists_v1";
const SEEN_RELEASES_KEY = "cmp_seen_releases_v1";

function formatRuDate(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString("ru-RU", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export function LibraryHub({
  currentTrack,
  followedArtists,
  onPlayTrack,
}: LibraryHubProps) {
  const [mounted, setMounted] = useState(false);
  const [openTab, setOpenTab] = useState<"playlists" | "releases" | "notifications" | null>(null);

  const [playlists, setPlaylists] = useState<UserPlaylist[]>([]);
  const [newPlaylistName, setNewPlaylistName] = useState("");
  const [activePlaylistId, setActivePlaylistId] = useState<string>("");

  const [releases, setReleases] = useState<NewReleaseItem[]>([]);
  const [releasesLoading, setReleasesLoading] = useState(false);
  const [seenIds, setSeenIds] = useState<string[]>([]);

  useEffect(() => {
    setMounted(true);
    try {
      const rawPl = window.localStorage.getItem(PLAYLISTS_KEY);
      if (rawPl) {
        const parsed = JSON.parse(rawPl) as UserPlaylist[];
        if (Array.isArray(parsed)) {
          setPlaylists(parsed);
          if (parsed[0]) setActivePlaylistId(parsed[0].id);
        }
      }
      const rawSeen = window.localStorage.getItem(SEEN_RELEASES_KEY);
      if (rawSeen) {
        const parsedSeen = JSON.parse(rawSeen) as string[];
        if (Array.isArray(parsedSeen)) setSeenIds(parsedSeen);
      }
    } catch {
      // пропускаем при повреждённом localStorage
    }
  }, []);

  function savePlaylists(next: UserPlaylist[]) {
    setPlaylists(next);
    try {
      window.localStorage.setItem(PLAYLISTS_KEY, JSON.stringify(next));
    } catch {
      // пропускаем при переполнении localStorage
    }
  }

  function saveSeen(next: string[]) {
    setSeenIds(next);
    try {
      window.localStorage.setItem(SEEN_RELEASES_KEY, JSON.stringify(next));
    } catch {
      // пропускаем при переполнении localStorage
    }
  }

  const artistsKey = useMemo(
    () =>
      [...new Set(followedArtists.map((a) => a.trim()).filter(Boolean))]
        .slice(0, 8)
        .join("|"),
    [followedArtists],
  );

  useEffect(() => {
    if (!artistsKey) {
      setReleases([]);
      return;
    }

    let cancelled = false;
    setReleasesLoading(true);
    const names = artistsKey.split("|");
    const itunesBase = "https://" + "itunes." + "apple.com";

    void (async () => {
      try {
        const collected: NewReleaseItem[] = [];
        const seenCol = new Set<number>();

        for (const artistName of names) {
          const searchRes = await fetch(
            `${itunesBase}/search?` +
              new URLSearchParams({
                term: artistName,
                media: "music",
                entity: "musicArtist",
                country: "RU",
                limit: "2",
              }).toString(),
          );
          if (!searchRes.ok) continue;
          const searchData = (await searchRes.json()) as {
            results?: Array<{ artistId?: number; artistName?: string }>;
          };
          const hit = searchData.results?.[0];
          if (!hit?.artistId) continue;

          const relRes = await fetch(
            `${itunesBase}/lookup?` +
              new URLSearchParams({
                id: String(hit.artistId),
                entity: "album",
                country: "RU",
                limit: "10",
              }).toString(),
          );
          if (!relRes.ok) continue;
          const relData = (await relRes.json()) as {
            results?: Array<{
              wrapperType?: string;
              collectionId?: number;
              collectionName?: string;
              artistName?: string;
              artworkUrl100?: string;
              releaseDate?: string;
              trackCount?: number;
            }>;
          };

          for (const item of relData.results ?? []) {
            if (
              item.wrapperType !== "collection" ||
              !item.collectionId ||
              !item.collectionName ||
              seenCol.has(item.collectionId)
            ) {
              continue;
            }
            seenCol.add(item.collectionId);
            const rawTitle = item.collectionName.trim();
            const count = item.trackCount ?? 1;
            const isEp = /\s-\s*EP$/i.test(rawTitle) || (count >= 4 && count <= 6);
            const isSingle = /\s-\s*Single$/i.test(rawTitle) || (!isEp && count <= 3);
            collected.push({
              id: `rel-${item.collectionId}`,
              collectionId: item.collectionId,
              artist: (item.artistName ?? hit.artistName ?? artistName).trim(),
              title: rawTitle.replace(/\s-\s*(Single|EP)$/i, ""),
              coverUrl: (item.artworkUrl100 ?? "").replace("100x100bb", "600x600bb"),
              releaseDate: item.releaseDate ?? "",
              trackCount: count,
              kind: isEp ? "EP" : isSingle ? "Сингл" : "Альбом",
            });
          }
        }

        collected.sort(
          (a, b) => new Date(b.releaseDate).getTime() - new Date(a.releaseDate).getTime(),
        );
        if (!cancelled) {
          setReleases(collected.slice(0, 24));
        }
      } catch {
        if (!cancelled) setReleases([]);
      } finally {
        if (!cancelled) setReleasesLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [artistsKey]);

  const unreadReleases = useMemo(
    () => releases.filter((r) => !seenIds.includes(r.id)),
    [releases, seenIds],
  );

  function handleCreatePlaylist(e: React.FormEvent) {
    e.preventDefault();
    const clean = newPlaylistName.trim();
    if (!clean) return;
    const created: UserPlaylist = {
      id: `pl-${Date.now()}`,
      name: clean,
      tracks: currentTrack ? [currentTrack] : [],
    };
    const next = [created, ...playlists];
    savePlaylists(next);
    setActivePlaylistId(created.id);
    setNewPlaylistName("");
  }

  function handleAddCurrentToPlaylist(playlistId: string) {
    if (!currentTrack) return;
    const key = `${currentTrack.title.trim().toLowerCase()}::${currentTrack.artist.trim().toLowerCase()}`;
    const next = playlists.map((pl) => {
      if (pl.id !== playlistId) return pl;
      const exists = pl.tracks.some(
        (t) => `${t.title.trim().toLowerCase()}::${t.artist.trim().toLowerCase()}` === key,
      );
      if (exists) return pl;
      return { ...pl, tracks: [currentTrack, ...pl.tracks] };
    });
    savePlaylists(next);
  }

  function handleRemoveFromPlaylist(playlistId: string, trackId: string) {
    const next = playlists.map((pl) =>
      pl.id === playlistId
        ? { ...pl, tracks: pl.tracks.filter((t) => t.id !== trackId) }
        : pl,
    );
    savePlaylists(next);
  }

  function handleDeletePlaylist(playlistId: string) {
    const next = playlists.filter((pl) => pl.id !== playlistId);
    savePlaylists(next);
    if (activePlaylistId === playlistId) {
      setActivePlaylistId(next[0]?.id ?? "");
    }
  }

  async function handlePlayRelease(rel: NewReleaseItem) {
    const itunesBase = "https://" + "itunes." + "apple.com";
    try {
      const res = await fetch(
        `${itunesBase}/lookup?` +
          new URLSearchParams({
            id: String(rel.collectionId),
            entity: "song",
            country: "RU",
          }).toString(),
      );
      if (!res.ok) return;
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
      const firstSong = (data.results ?? []).find(
        (item) => item.wrapperType === "track" && item.trackName,
      );
      if (!firstSong) return;

      if (!seenIds.includes(rel.id)) {
        saveSeen([...seenIds, rel.id]);
      }
      setOpenTab(null);
      onPlayTrack({
        id: `rel-song-${firstSong.trackId ?? Date.now()}`,
        title: firstSong.trackName!.trim(),
        artist: (firstSong.artistName ?? rel.artist).trim(),
        album: (firstSong.collectionName ?? rel.title).trim(),
        durationMs: firstSong.trackTimeMillis ?? 180_000,
        audioUrl: firstSong.previewUrl ?? "",
        coverUrl:
          (firstSong.artworkUrl100 ?? "").replace("100x100bb", "600x600bb") || rel.coverUrl,
      });
    } catch {
      // пропускаем при обрыве сети
    }
  }

  function markAllNotificationsRead() {
    saveSeen([...new Set([...seenIds, ...releases.map((r) => r.id)])]);
  }

  const activePlaylist = playlists.find((p) => p.id === activePlaylistId) ?? playlists[0] ?? null;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpenTab("playlists")}
        className="rounded-full border border-[#d4af6a]/35 bg-[#14110d] px-3 py-1.5 text-xs font-medium text-[#fae8b8] transition hover:border-[#fae8b8]"
      >
        Плейлисты{playlists.length > 0 ? ` (${playlists.length})` : ""}
      </button>

      <button
        type="button"
        onClick={() => setOpenTab("releases")}
        className="hidden rounded-full border border-[#d4af6a]/35 bg-[#14110d] px-3 py-1.5 text-xs font-medium text-[#fae8b8] transition hover:border-[#fae8b8] sm:inline-flex"
      >
        Новые релизы
      </button>

      <button
        type="button"
        onClick={() => setOpenTab("notifications")}
        title="Уведомления о новинках"
        className="relative flex h-8 w-8 items-center justify-center rounded-full border border-[#d4af6a]/35 bg-[#14110d] text-xs text-[#fae8b8] transition hover:border-[#fae8b8]"
      >
        <span>🔔</span>
        {unreadReleases.length > 0 && (
          <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#fae8b8] px-1 text-[9px] font-bold text-[#0a0907]">
            {unreadReleases.length > 9 ? "9+" : unreadReleases.length}
          </span>
        )}
      </button>

      {mounted &&
        openTab &&
        createPortal(
          <div
            onClick={() => setOpenTab(null)}
            className="cmp-modal-overlay flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="flex max-h-[82vh] w-full max-w-2xl flex-col rounded-2xl border border-[#d4af6a]/45 bg-[#0e0b06] p-5 shadow-2xl"
            >
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-[#d4af6a]/20 pb-3">
                <div className="flex flex-wrap gap-2">
                  {(
                    [
                      { id: "playlists", label: `Плейлисты (${playlists.length})` },
                      { id: "releases", label: `Новые релизы (${releases.length})` },
                      { id: "notifications", label: `Уведомления (${unreadReleases.length})` },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setOpenTab(tab.id)}
                      className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                        openTab === tab.id
                          ? "bg-[#fae8b8] text-[#0a0907]"
                          : "border border-[#d4af6a]/25 text-[#9e8e70] hover:text-[#fae8b8]"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => setOpenTab(null)}
                  className="text-xs text-[#9e8e70] hover:text-[#f4eee2]"
                >
                  ✕
                </button>
              </div>

              {openTab === "playlists" && (
                <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
                  <form onSubmit={handleCreatePlaylist} className="flex gap-2">
                    <input
                      type="text"
                      value={newPlaylistName}
                      onChange={(e) => setNewPlaylistName(e.target.value)}
                      placeholder="Название нового плейлиста"
                      className="flex-1 rounded-xl border border-[#d4af6a]/30 bg-[#080705] px-3.5 py-2 text-xs text-[#f4eee2] outline-none focus:border-[#fae8b8]"
                    />
                    <button
                      type="submit"
                      className="rounded-xl bg-gradient-to-r from-[#fae8b8] via-[#d4af6a] to-[#a8823c] px-4 py-2 text-xs font-bold text-[#0a0907]"
                    >
                      Создать
                    </button>
                  </form>

                  {playlists.length === 0 ? (
                    <p className="py-8 text-center text-xs text-[#9e8e70]">
                      Пока нет ни одного плейлиста — создай первый сверху
                    </p>
                  ) : (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center gap-2">
                        {playlists.map((pl) => (
                          <button
                            key={pl.id}
                            type="button"
                            onClick={() => setActivePlaylistId(pl.id)}
                            className={`rounded-full border px-3 py-1 text-xs transition ${
                              activePlaylist?.id === pl.id
                                ? "border-[#fae8b8] bg-[#241c0e] text-[#fae8b8]"
                                : "border-[#d4af6a]/25 text-[#9e8e70] hover:text-[#f4eee2]"
                            }`}
                          >
                            {pl.name} ({pl.tracks.length})
                          </button>
                        ))}
                      </div>

                      {activePlaylist && (
                        <div className="space-y-2 rounded-xl border border-[#d4af6a]/20 bg-[#130f09] p-3.5">
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#d4af6a]/15 pb-2">
                            <span className="text-sm font-bold text-[#fae8b8]">
                              {activePlaylist.name}
                            </span>
                            <div className="flex items-center gap-2">
                              {currentTrack && (
                                <button
                                  type="button"
                                  onClick={() => handleAddCurrentToPlaylist(activePlaylist.id)}
                                  className="rounded-full border border-[#d4af6a]/45 bg-[#1b150c] px-3 py-1 text-[11px] font-medium text-[#fae8b8] hover:border-[#fae8b8]"
                                >
                                  + Добавить «{currentTrack.title}»
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleDeletePlaylist(activePlaylist.id)}
                                className="rounded-full border border-red-400/35 px-2.5 py-1 text-[11px] text-red-300 hover:border-red-300"
                              >
                                Удалить
                              </button>
                            </div>
                          </div>

                          {activePlaylist.tracks.length === 0 ? (
                            <p className="py-5 text-center text-xs text-[#9e8e70]">
                              В этом плейлисте пока пусто
                            </p>
                          ) : (
                            <div className="space-y-1.5">
                              {activePlaylist.tracks.map((track) => (
                                <div
                                  key={track.id}
                                  className="flex items-center justify-between gap-3 rounded-lg px-2 py-1.5 hover:bg-[#1c160d]"
                                >
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setOpenTab(null);
                                      onPlayTrack(track);
                                    }}
                                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                                  >
                                    {track.coverUrl ? (
                                      <img loading="lazy" decoding="async"
                                        src={track.coverUrl}
                                        alt={track.title}
                                        className="h-9 w-9 shrink-0 rounded-lg object-cover"
                                      />
                                    ) : (
                                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#21190f] text-xs text-[#d4af6a]">
                                        ♪
                                      </div>
                                    )}
                                    <div className="min-w-0">
                                      <div className="truncate text-xs font-semibold text-[#f4eee2]">
                                        {track.title}
                                      </div>
                                      <div className="truncate text-[11px] text-[#9e8e70]">
                                        {track.artist}
                                      </div>
                                    </div>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleRemoveFromPlaylist(activePlaylist.id, track.id)
                                    }
                                    className="shrink-0 text-xs text-[#9e8e70] hover:text-red-300"
                                  >
                                    ✕
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {openTab === "releases" && (
                <div className="min-h-0 flex-1 overflow-y-auto">
                  {followedArtists.length === 0 ? (
                    <p className="py-10 text-center text-xs text-[#9e8e70]">
                      Подпишись хотя бы на одного исполнителя — здесь появятся его свежие альбомы, EP и синглы
                    </p>
                  ) : releasesLoading ? (
                    <p className="py-10 text-center text-xs text-[#9e8e70]">
                      Проверяю свежие релизы подписок...
                    </p>
                  ) : releases.length === 0 ? (
                    <p className="py-10 text-center text-xs text-[#9e8e70]">
                      Релизы по твоим подпискам пока не найдены
                    </p>
                  ) : (
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                      {releases.map((rel) => (
                        <button
                          key={rel.id}
                          type="button"
                          onClick={() => void handlePlayRelease(rel)}
                          className="group flex flex-col rounded-xl border border-[#d4af6a]/20 bg-[#130f09] p-2.5 text-left transition hover:border-[#fae8b8]"
                        >
                          <div className="aspect-square w-full overflow-hidden rounded-lg bg-[#1c160d]">
                            {rel.coverUrl && (
                              <img loading="lazy" decoding="async"
                                src={rel.coverUrl}
                                alt={rel.title}
                                className="h-full w-full object-cover transition group-hover:scale-105"
                              />
                            )}
                          </div>
                          <div className="mt-2 truncate text-xs font-semibold text-[#f4eee2]">
                            {rel.title}
                          </div>
                          <div className="truncate text-[11px] text-[#9e8e70]">{rel.artist}</div>
                          <div className="mt-0.5 text-[10px] text-[#d4af6a]">
                            {rel.kind} · {formatRuDate(rel.releaseDate)}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {openTab === "notifications" && (
                <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
                  {unreadReleases.length > 0 && (
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={markAllNotificationsRead}
                        className="rounded-full border border-[#d4af6a]/35 px-3 py-1 text-[11px] text-[#fae8b8] hover:border-[#fae8b8]"
                      >
                        Отметить всё прочитанным
                      </button>
                    </div>
                  )}

                  {unreadReleases.length === 0 ? (
                    <p className="py-10 text-center text-xs text-[#9e8e70]">
                      Новых уведомлений пока нет — когда у подписок выйдет сингл, EP или альбом, он появится здесь
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {unreadReleases.map((rel) => (
                        <button
                          key={rel.id}
                          type="button"
                          onClick={() => void handlePlayRelease(rel)}
                          className="flex w-full items-center gap-3 rounded-xl border border-[#d4af6a]/30 bg-[#16110a] p-2.5 text-left transition hover:border-[#fae8b8]"
                        >
                          {rel.coverUrl && (
                            <img loading="lazy" decoding="async"
                              src={rel.coverUrl}
                              alt={rel.title}
                              className="h-11 w-11 shrink-0 rounded-lg object-cover"
                            />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs font-semibold text-[#fae8b8]">
                              Вышел {rel.kind.toLowerCase()}: {rel.title}
                            </div>
                            <div className="truncate text-[11px] text-[#9e8e70]">
                              {rel.artist} · {formatRuDate(rel.releaseDate)}
                            </div>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}