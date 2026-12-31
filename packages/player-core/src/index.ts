export type RepeatMode = "off" | "all" | "one";

export interface LyricLine {
  timeMs: number;
  text: string;
}

export interface Track {
  id: string;
  title: string;
  artist: string;
  album?: string;
  durationMs: number;
  audioUrl: string;
  coverUrl?: string;
  lrcRaw?: string;
}

export interface AudioEngine {
  load(track: Track, autoPlay?: boolean): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  seek(positionMs: number): Promise<void>;
  setVolume(volume: number): void;
  onTimeUpdate(cb: (positionMs: number) => void): () => void;
  onEnded(cb: () => void): () => void;
  /** Необязательно: движок сообщает об ошибке загрузки/потока */
  onError?(cb: (message: string) => void): () => void;
}

const LRC_TAG = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

export function parseLrc(raw: string): LyricLine[] {
  const lines: LyricLine[] = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const matches = [...rawLine.matchAll(LRC_TAG)];
    if (matches.length === 0) continue;
    const text = rawLine.replace(LRC_TAG, "").trim();
    if (!text) continue;
    for (const match of matches) {
      const minutes = Number(match[1]);
      const seconds = Number(match[2]);
      const fraction = match[3] ?? "0";
      const millis = Number(fraction.padEnd(3, "0").slice(0, 3));
      lines.push({
        timeMs: minutes * 60_000 + seconds * 1_000 + millis,
        text,
      });
    }
  }
  return lines.sort((a, b) => a.timeMs - b.timeMs);
}

export function findActiveLyricIndex(lines: LyricLine[], positionMs: number): number {
  let low = 0;
  let high = lines.length - 1;
  let result = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (lines[mid].timeMs <= positionMs) {
      result = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return result;
}
