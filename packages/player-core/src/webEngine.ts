import type { AudioEngine, Track } from "./index";

export interface CmpPresencePayload {
  title: string;
  artist: string;
  album: string;
  coverUrl: string;
  isPlaying: boolean;
  positionMs: number;
  durationMs: number;
  updatedAt: number;
}

declare global {
  interface Window {
    __CMP_PRESENCE__?: CmpPresencePayload | null;
  }
}

const HLS_TIMEOUT_MS = 15_000;

function isHlsSource(url: string): boolean {
  return url.includes("/api/sc/playlist") || /\.m3u8(\?|#|$)/i.test(url);
}

export function createWebAudioEngine(): AudioEngine {
  const audio = new Audio();
  audio.preload = "auto";
  audio.preservesPitch = true;

  let activeTrack: Track | null = null;
  let audioCtx: AudioContext | null = null;
  let gainNode: GainNode | null = null;
  let targetGain = 0.72;
  let hls: import("hls.js").default | null = null;
  let loadSeq = 0;
  let lastErrorAt = 0;
  const errorListeners = new Set<(message: string) => void>();

  function emitError(message: string) {
    // не спамим одинаковыми ошибками подряд
    const now = Date.now();
    if (now - lastErrorAt < 1500) return;
    lastErrorAt = now;
    for (const cb of errorListeners) {
      try {
        cb(message);
      } catch {
        // слушатель не должен ломать движок
      }
    }
  }

  function destroyHls() {
    if (hls) {
      try {
        hls.destroy();
      } catch {
        // ignore
      }
      hls = null;
    }
  }

  function publishPresence(isPlaying: boolean) {
    if (typeof window === "undefined") return;
    if (!activeTrack) {
      window.__CMP_PRESENCE__ = null;
      return;
    }

    const durationSec =
      Number.isFinite(audio.duration) && audio.duration > 0
        ? audio.duration
        : activeTrack.durationMs / 1000;
    const positionSec = Math.min(Math.max(0, audio.currentTime || 0), durationSec || 0);
    const posMs = Math.floor(positionSec * 1000);
    const durMs = Math.floor(durationSec * 1000);

    window.__CMP_PRESENCE__ = {
      title: activeTrack.title,
      artist: activeTrack.artist,
      album: activeTrack.album ?? "C.M.P Music",
      coverUrl: activeTrack.coverUrl ?? "",
      isPlaying,
      positionMs: posMs,
      durationMs: durMs,
      updatedAt: Date.now(),
    };

    if (typeof document !== "undefined" && document.body) {
      document.body.dataset.cmpTitle = activeTrack.title;
      document.body.dataset.cmpArtist = activeTrack.artist;
      document.body.dataset.cmpAlbum = activeTrack.album ?? "C.M.P Music";
      document.body.dataset.cmpCover = activeTrack.coverUrl ?? "";
      document.body.dataset.cmpPlaying = isPlaying ? "1" : "0";
      document.body.dataset.cmpPos = String(posMs);
      document.body.dataset.cmpDur = String(durMs);
    }

    if ("mediaSession" in navigator) {
      navigator.mediaSession.playbackState = isPlaying ? "playing" : "paused";
      if (typeof navigator.mediaSession.setPositionState === "function" && durationSec > 0) {
        try {
          navigator.mediaSession.setPositionState({
            duration: durationSec,
            playbackRate: audio.playbackRate || 1,
            position: positionSec,
          });
        } catch {
          // позиция может быть вне диапазона во время переключения трека
        }
      }
    }
  }

  function ensureAudioGraph() {
    if (audioCtx) {
      if (audioCtx.state === "suspended") {
        void audioCtx.resume();
      }
      return;
    }
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;

    audioCtx = new Ctx();
    const source = audioCtx.createMediaElementSource(audio);
    const compressor = audioCtx.createDynamicsCompressor();
    compressor.threshold.value = -16;
    compressor.knee.value = 18;
    compressor.ratio.value = 3;
    compressor.attack.value = 0.005;
    compressor.release.value = 0.18;

    gainNode = audioCtx.createGain();
    gainNode.gain.value = targetGain;

    source.connect(compressor);
    compressor.connect(gainNode);
    gainNode.connect(audioCtx.destination);
  }

  audio.addEventListener("play", () => publishPresence(true));
  audio.addEventListener("pause", () => publishPresence(false));
  audio.addEventListener("timeupdate", () => publishPresence(!audio.paused));
  audio.addEventListener("ended", () => publishPresence(false));
  audio.addEventListener("error", () => {
    if (hls) return; // ошибками HLS занимается hls.js
    if (!audio.src) return;
    emitError("audio_error");
  });

  async function attachHls(url: string, seq: number): Promise<void> {
    const mod = await import("hls.js");
    if (seq !== loadSeq) return;
    const Hls = mod.default;

    if (!Hls.isSupported()) {
      if (audio.canPlayType("application/vnd.apple.mpegurl") || audio.canPlayType("application/x-mpegURL")) {
        audio.src = url;
        audio.load();
        return;
      }
      throw new Error("hls_not_supported");
    }

    await new Promise<void>((resolve, reject) => {
      const instance = new Hls({
        enableWorker: true,
        backBufferLength: 30,
        maxBufferLength: 30,
        manifestLoadingTimeOut: 12_000,
        manifestLoadingMaxRetry: 2,
        levelLoadingTimeOut: 12_000,
        fragLoadingTimeOut: 20_000,
        fragLoadingMaxRetry: 3,
      });
      hls = instance;
      let settled = false;
      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        if (err) {
          if (hls === instance) destroyHls();
          reject(err);
        } else {
          resolve();
        }
      };
      const timer = window.setTimeout(() => finish(new Error("hls_timeout")), HLS_TIMEOUT_MS);

      instance.on(Hls.Events.MANIFEST_PARSED, () => finish());
      instance.on(Hls.Events.ERROR, (_event, data) => {
        if (!data.fatal) return;
        const message = `hls:${data.type}:${data.details}`;
        if (!settled) {
          finish(new Error(message));
        } else {
          emitError(message);
        }
      });

      instance.attachMedia(audio);
      instance.loadSource(url);
    });
  }

  return {
    async load(track: Track, autoPlay = true) {
      activeTrack = track;
      const seq = ++loadSeq;
      audio.pause();
      destroyHls();
      audio.removeAttribute("src");
      audio.load();

      if ("mediaSession" in navigator) {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: track.title,
          artist: track.artist,
          album: track.album ?? "C.M.P Music",
          artwork: track.coverUrl ? [{ src: track.coverUrl, sizes: "512x512" }] : [],
        });
        navigator.mediaSession.setActionHandler("play", () => void audio.play());
        navigator.mediaSession.setActionHandler("pause", () => audio.pause());
      }

      publishPresence(false);

      if (isHlsSource(track.audioUrl)) {
        await attachHls(track.audioUrl, seq);
        if (seq !== loadSeq) return;
      } else {
        audio.src = track.audioUrl;
        audio.load();
      }

      if (autoPlay) {
        ensureAudioGraph();
        try {
          await audio.play();
        } catch (err) {
          if (seq === loadSeq) emitError(err instanceof Error ? err.message : "play_failed");
          throw err;
        }
      }
    },
    async play() {
      ensureAudioGraph();
      await audio.play();
    },
    async pause() {
      audio.pause();
    },
    async seek(positionMs: number) {
      audio.currentTime = Math.max(0, positionMs / 1000);
      publishPresence(!audio.paused);
    },
    setVolume(volume: number) {
      const clamped = Math.min(1, Math.max(0, volume));
      targetGain = clamped * clamped;
      if (gainNode) {
        gainNode.gain.value = targetGain;
      } else {
        audio.volume = targetGain;
      }
    },
    onTimeUpdate(cb) {
      const handler = () => cb(Math.floor(audio.currentTime * 1000));
      audio.addEventListener("timeupdate", handler);
      return () => audio.removeEventListener("timeupdate", handler);
    },
    onEnded(cb) {
      audio.addEventListener("ended", cb);
      return () => audio.removeEventListener("ended", cb);
    },
    onError(cb) {
      errorListeners.add(cb);
      return () => errorListeners.delete(cb);
    },
  };
}
