"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { Track } from "@cmp-music/player-core";

export type RepeatMode = "off" | "all" | "one";

interface ParsedLrcLine {
  timeMs: number;
  text: string;
}

function parseSimpleLrc(raw: string): ParsedLrcLine[] {
  if (!raw.trim()) return [];
  const out: ParsedLrcLine[] = [];
  for (const row of raw.split(/\r?\n/)) {
    const match = row.match(/^\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]\s*(.*)$/);
    if (!match) continue;
    const min = Number(match[1]);
    const sec = Number(match[2]);
    const fracRaw = match[3] ?? "0";
    const fracMs =
      fracRaw.length === 3
        ? Number(fracRaw)
        : fracRaw.length === 2
          ? Number(fracRaw) * 10
          : Number(fracRaw) * 100;
    const text = match[4].trim();
    if (!text) continue;
    out.push({ timeMs: (min * 60 + sec) * 1000 + fracMs, text });
  }
  return out.sort((a, b) => a.timeMs - b.timeMs);
}

function fmtTime(ms: number): string {
  const safe = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

interface YtmPlayerSheetProps {
  open: boolean;
  track: Track | null;
  isPlaying: boolean;
  positionMs: number;
  durationMs: number;
  queue: Track[];
  similar: Track[];
  shuffle: boolean;
  repeatMode: RepeatMode;
  onClose: () => void;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (nextMs: number) => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onSelectTrack: (track: Track) => void;
  onOpenArtist: (artistName: string) => void;
}

const LIKES_KEY = "cmp_likes_v1";

export function YtmPlayerSheet({
  open,
  track,
  isPlaying,
  positionMs,
  durationMs,
  queue,
  similar,
  shuffle,
  repeatMode,
  onClose,
  onTogglePlay,
  onPrev,
  onNext,
  onSeek,
  onToggleShuffle,
  onCycleRepeat,
  onSelectTrack,
  onOpenArtist,
}: YtmPlayerSheetProps) {
  const [mounted, setMounted] = useState(false);
  const [tab, setTab] = useState<"queue" | "lyrics" | "similar">("queue");
  const [likedKeys, setLikedKeys] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setMounted(true);
    try {
      const raw = window.localStorage.getItem(LIKES_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as string[];
        if (Array.isArray(parsed)) setLikedKeys(parsed);
      }
    } catch {
      // пропускаем при ошибке чтения хранилища
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  const trackKey = track
    ? `${track.title.trim().toLowerCase()}::${track.artist.trim().toLowerCase()}`
    : "";
  const isLiked = Boolean(trackKey && likedKeys.includes(trackKey));

  const lrcLines = useMemo(() => parseSimpleLrc(track?.lrcRaw ?? ""), [track?.lrcRaw]);
  const activeLineIdx = useMemo(() => {
    let idx = -1;
    for (let i = 0; i < lrcLines.length; i++) {
      if (lrcLines[i].timeMs <= positionMs + 250) idx = i;
      else break;
    }
    return idx;
  }, [lrcLines, positionMs]);

  function toggleLike() {
    if (!trackKey) return;
    const next = isLiked
      ? likedKeys.filter((k) => k !== trackKey)
      : [trackKey, ...likedKeys];
    setLikedKeys(next);
    try {
      window.localStorage.setItem(LIKES_KEY, JSON.stringify(next));
    } catch {
      // пропускаем при переполнении хранилища
    }
  }

  async function handleShare() {
    if (!track) return;
    const text = `${track.artist} — ${track.title} · ${window.location.origin}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // буфер обмена недоступен
    }
  }

  if (!mounted || !open || !track) return null;

  const safeDur = Math.max(durationMs || track.durationMs || 1000, 1000);
  const clampedPos = Math.min(Math.max(positionMs, 0), safeDur);

  let touchStartY = 0;
  let touchStartX = 0;
  let touchStartAt = 0;
  let touchDeltaY = 0;
  let touchActive = false;

  const hasScrolledParent = (target: EventTarget | null, stopEl: HTMLElement) => {
    let el = target instanceof HTMLElement ? target : null;
    while (el && el !== stopEl) {
      if (el.scrollTop > 2 && el.scrollHeight > el.clientHeight + 2) {
        return true;
      }
      el = el.parentElement;
    }
    return false;
  };

  const handleSheetTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("input, textarea, select, [role='slider']")) return;
    if (hasScrolledParent(e.target, e.currentTarget)) return;
    touchStartY = e.touches[0].clientY;
    touchStartX = e.touches[0].clientX;
    touchStartAt = Date.now();
    touchDeltaY = 0;
    touchActive = true;
    e.currentTarget.style.transition = "none";
  };

  const handleSheetTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!touchActive || e.touches.length !== 1) return;
    const dy = e.touches[0].clientY - touchStartY;
    const dx = Math.abs(e.touches[0].clientX - touchStartX);
    if (dy <= 0 || (dy < 16 && dx > dy)) {
      touchDeltaY = 0;
      e.currentTarget.style.transform = "";
      return;
    }
    if (hasScrolledParent(e.target, e.currentTarget)) {
      touchActive = false;
      touchDeltaY = 0;
      e.currentTarget.style.transform = "";
      return;
    }
    touchDeltaY = dy;
    e.currentTarget.style.transform = `translate3d(0, ${Math.min(dy, 360)}px, 0)`;
  };

  const handleSheetTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!touchActive) return;
    touchActive = false;
    const el = e.currentTarget;
    const elapsed = Date.now() - touchStartAt;
    const shouldClose = touchDeltaY > 95 || (touchDeltaY > 50 && elapsed < 260);
    el.style.transition = "transform 180ms ease-out";
    if (shouldClose) {
      el.style.transform = "translate3d(0, 100%, 0)";
      touchDeltaY = 0;
      onClose();
      return;
    }
    touchDeltaY = 0;
    el.style.transform = "";
  };

  return createPortal(
    <div
      onTouchStart={handleSheetTouchStart}
      onTouchMove={handleSheetTouchMove}
      onTouchEnd={handleSheetTouchEnd}
      onTouchCancel={handleSheetTouchEnd}
      style={{ position: "fixed", inset: 0, zIndex: 9500, willChange: "transform" }}
      className="flex flex-col overflow-hidden bg-[#070503] text-[#f4eee2]"
    >
      {track.coverUrl && (
        <img
          src={track.coverUrl}
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover opacity-30 blur-3xl saturate-150"
        />
      )}
      <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(180deg,rgba(7,5,3,0.68)_0%,rgba(7,5,3,0.88)_55%,rgba(7,5,3,0.97)_100%)]" />

      <div className="relative z-10 mx-auto flex h-full w-full max-w-5xl flex-col px-4 pt-3 pb-4 md:px-8 md:pt-5">
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onClose}
            aria-label="Свернуть плеер"
            className="flex h-10 w-10 items-center justify-center rounded-full border border-[#d4af6a]/30 bg-[#120e09]/80 text-lg text-[#fae8b8] hover:border-[#fae8b8]"
          >
            ⌄
          </button>

          <div className="rounded-full border border-[#d4af6a]/30 bg-[#120e09]/80 px-3.5 py-1 text-[11px] font-semibold uppercase tracking-widest text-[#fae8b8]">
            Песня · C.M.P Music
          </div>

          <button
            type="button"
            onClick={() => void handleShare()}
            className="rounded-full border border-[#d4af6a]/30 bg-[#120e09]/80 px-3 py-1.5 text-[11px] text-[#fae8b8] hover:border-[#fae8b8]"
          >
            {copied ? "Скопировано" : "Поделиться"}
          </button>
        </div>

        <div className="mt-3 flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto pb-4 md:mt-6 md:grid md:grid-cols-[minmax(290px,400px)_1fr] md:items-start md:gap-8 md:overflow-hidden">
          <div className="mx-auto flex w-full max-w-[360px] shrink-0 flex-col items-center justify-center md:max-w-[400px]">
            <button
              type="button"
              onClick={onTogglePlay}
              aria-label={isPlaying ? "Пауза" : "Играть"}
              className="group relative block cursor-pointer overflow-hidden text-left aspect-square w-full max-w-[260px] overflow-hidden rounded-2xl border border-[#d4af6a]/40 bg-[#141009] shadow-[0_24px_65px_rgba(0,0,0,0.8)] sm:max-w-[320px] md:max-w-[380px]"
            >
              {track.coverUrl ? (
                <img
                  src={track.coverUrl}
                  alt={track.title}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center text-5xl text-[#d4af6a]">
                  ♪
                </div>
              )}
            <span
                className={`pointer-events-none absolute inset-0 flex items-center justify-center bg-black/30 transition-opacity ${
                  isPlaying ? "opacity-0 group-hover:opacity-100 group-active:opacity-100" : "opacity-100"
                }`}
              >
                <span className="flex h-16 w-16 items-center justify-center rounded-full border border-[#fae8b8]/60 bg-black/65 text-2xl text-[#fae8b8] shadow-lg backdrop-blur-sm">
                  {isPlaying ? "❚❚" : "▶"}
                </span>
              </span>
            </button>

            <div className="mt-4 flex w-full max-w-[380px] items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="truncate text-lg font-bold text-[#fff7df] md:text-xl">
                  {track.title}
                </h2>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                <span className="truncate text-xs text-[#d7c69d]">{track.artist}</span>
                <button
                  type="button"
                  onClick={() => {
                    const targetArtist = track.artist.trim();
                    onOpenArtist(targetArtist);
                    requestAnimationFrame(() => onClose());
                  }}
                  className="shrink-0 rounded-full border border-[#d4af6a]/45 bg-[#1b150b] px-3 py-1 text-[11px] font-medium text-[#fae8b8] transition hover:border-[#fae8b8] active:scale-95"
                >
                  Профиль
                </button>
              </div>
              </div>

              <button
                type="button"
                onClick={toggleLike}
                aria-label="Нравится"
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full border text-base transition ${
                  isLiked
                    ? "border-[#fae8b8] bg-[#2a200d] text-[#fae8b8]"
                    : "border-[#d4af6a]/30 bg-[#141009] text-[#9e8e70] hover:text-[#fae8b8]"
                }`}
              >
                {isLiked ? "♥" : "♡"}
              </button>
            </div>

            <div className="mt-4 w-full max-w-[380px]">
              <input
                type="range"
                min={0}
                max={safeDur}
                value={clampedPos}
                onChange={(e) => onSeek(Number(e.target.value))}
                className="h-1.5 w-full cursor-pointer accent-[#fae8b8]"
              />
              <div className="mt-1 flex justify-between text-[11px] tabular-nums text-[#9e8e70]">
                <span>{fmtTime(clampedPos)}</span>
                <span>{fmtTime(safeDur)}</span>
              </div>
            </div>

            <div className="mt-3 flex w-full max-w-[380px] items-center justify-between gap-2">
              <button
                type="button"
                onClick={onToggleShuffle}
                title="Перемешать"
                className={`rounded-full border px-3 py-1.5 text-[11px] font-semibold transition ${
                  shuffle
                    ? "border-[#fae8b8] bg-[#281e0c] text-[#fae8b8]"
                    : "border-[#d4af6a]/25 text-[#9e8e70] hover:text-[#fae8b8]"
                }`}
              >
                Перемешать
              </button>

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={onPrev}
                  aria-label="Предыдущий трек"
                  className="flex h-11 w-11 items-center justify-center rounded-full border border-[#d4af6a]/35 bg-[#15110a] text-[#fae8b8] hover:border-[#fae8b8]"
                >
                  <svg viewBox="0 0 24 24" className="h-4 w-4 fill-current">
                    <path d="M6 5h2.5v14H6V5zm4 7 9.5-7v14L10 12z" />
                  </svg>
                </button>

                <button
                  type="button"
                  onClick={onTogglePlay}
                  aria-label={isPlaying ? "Пауза" : "Играть"}
                  className="flex h-14 w-14 items-center justify-center rounded-full bg-gradient-to-br from-[#fff2c2] via-[#d4af6a] to-[#a8823c] text-xl font-bold text-[#0a0907] shadow-[0_0_28px_rgba(247,201,72,0.45)]"
                >
                  {isPlaying ? "❚❚" : "▶"}
                </button>

                <button
                  type="button"
                  onClick={onNext}
                  aria-label="Следующий трек"
                  className="flex h-11 w-11 items-center justify-center rounded-full border border-[#d4af6a]/35 bg-[#15110a] text-[#fae8b8] hover:border-[#fae8b8]"
                >
                  <svg viewBox="0 0 24 24" className="h-4 w-4 fill-current">
                    <path d="M15.5 5H18v14h-2.5V5zM4.5 19V5L14 12l-9.5 7z" />
                  </svg>
                </button>
              </div>

              <button
                type="button"
                onClick={onCycleRepeat}
                title="Повтор"
                className={`rounded-full border px-3 py-1.5 text-[11px] font-semibold transition ${
                  repeatMode !== "off"
                    ? "border-[#fae8b8] bg-[#281e0c] text-[#fae8b8]"
                    : "border-[#d4af6a]/25 text-[#9e8e70] hover:text-[#fae8b8]"
                }`}
              >
                {repeatMode === "one" ? "Повтор 1" : repeatMode === "all" ? "Повтор" : "Без повт."}
              </button>
            </div>
          </div>

          <div className="flex min-h-[280px] w-full flex-1 flex-col rounded-2xl border border-[#d4af6a]/25 bg-[#0e0b06]/80 p-3.5 backdrop-blur-md md:h-full md:min-h-0 md:p-4">
            <div className="mb-3 grid grid-cols-3 gap-2 border-b border-[#d4af6a]/20 pb-2.5">
              {(
                [
                  { id: "queue", label: `Далее (${queue.length})` },
                  { id: "lyrics", label: "Текст" },
                  { id: "similar", label: "Похожие" },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`rounded-full py-1.5 text-xs font-bold uppercase tracking-wider transition ${
                    tab === item.id
                      ? "bg-[#fae8b8] text-[#0a0907]"
                      : "text-[#9e8e70] hover:text-[#fae8b8]"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto pr-1">
              {tab === "queue" &&
                queue.map((item) => {
                  const active =
                    item.title.toLowerCase() === track.title.toLowerCase() &&
                    item.artist.toLowerCase() === track.artist.toLowerCase();
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onSelectTrack(item)}
                      className={`flex w-full items-center justify-between gap-3 rounded-xl px-2.5 py-2 text-left transition ${
                        active ? "bg-[#241c0d] text-[#fae8b8]" : "hover:bg-[#18130c]"
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        {item.coverUrl ? (
                          <img
                            src={item.coverUrl}
                            alt={item.title}
                            className="h-10 w-10 shrink-0 rounded-lg object-cover"
                          />
                        ) : (
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[#1d170e] text-xs text-[#d4af6a]">
                            ♪
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold">{item.title}</div>
                          <div className="truncate text-[11px] text-[#9e8e70]">{item.artist}</div>
                        </div>
                      </div>
                      <span className="shrink-0 text-[10px] tabular-nums text-[#9e8e70]">
                        {fmtTime(item.durationMs)}
                      </span>
                    </button>
                  );
                })}

              {tab === "lyrics" &&
                (lrcLines.length > 0 ? (
                  <div className="space-y-3 py-2">
                    {lrcLines.map((line, idx) => (
                      <button
                        key={`${line.timeMs}-${idx}`}
                        type="button"
                        onClick={() => onSeek(line.timeMs)}
                        className={`block w-full text-left text-base leading-snug transition ${
                          idx === activeLineIdx
                            ? "font-bold text-[#fff6d6]"
                            : "text-[#f4eee2]/55 hover:text-[#f4eee2]"
                        }`}
                      >
                        {line.text}
                      </button>
                    ))}
                  </div>
                ) : track.lrcRaw?.trim() ? (
                  <pre className="whitespace-pre-wrap py-2 font-sans text-sm leading-relaxed text-[#f4eee2]/85">
                    {track.lrcRaw}
                  </pre>
                ) : (
                  <p className="py-10 text-center text-xs text-[#9e8e70]">
                    Для этого трека текст пока не загружен
                  </p>
                ))}

              {tab === "similar" &&
                (similar.length > 0 ? (
                  similar.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onSelectTrack(item)}
                      className="flex w-full items-center justify-between gap-3 rounded-xl px-2.5 py-2 text-left transition hover:bg-[#18130c]"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <img
                          src={item.coverUrl}
                          alt={item.title}
                          className="h-10 w-10 shrink-0 rounded-lg object-cover"
                        />
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold text-[#f4eee2]">
                            {item.title}
                          </div>
                          <div className="truncate text-[11px] text-[#9e8e70]">{item.artist}</div>
                        </div>
                      </div>
                      <span className="shrink-0 text-[10px] tabular-nums text-[#9e8e70]">
                        {fmtTime(item.durationMs)}
                      </span>
                    </button>
                  ))
                ) : (
                  <p className="py-10 text-center text-xs text-[#9e8e70]">
                    Открой вкладку «Похожие», чтобы подгрузить подборку
                  </p>
                ))}
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}