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

interface CmpNativeBridge {
  load(
    url: string,
    title: string,
    artist: string,
    album: string,
    cover: string,
    durationMs: number,
    autoPlay: boolean,
  ): void;
  play(): void;
  pause(): void;
  seek(positionMs: number): void;
  setVolume(volume: number): void;
  stop(): void;
  getState(): string;
}

interface CmpNativeState {
  state: number;
  positionMs: number;
  durationMs: number;
  playing: boolean;
  endedSeq?: number;
  errorSeq?: number;
}

interface CmpNativeEvent {
  type: "ready" | "playing" | "paused" | "ended" | "error";
  positionMs?: number;
  durationMs?: number;
  message?: string;
}

declare global {
  interface Window {
    __CMP_PRESENCE__?: CmpPresencePayload | null;
    CMPNative?: CmpNativeBridge;
    __CMP_NATIVE_EVENT__?: (evt: CmpNativeEvent) => void;
  }
}

const HLS_TIMEOUT_MS = 15_000;

function isHlsSource(url: string): boolean {
  return url.includes("/api/sc/playlist") || /\.m3u8(\?|#|$)/i.test(url);
}

function publishPresence(
  track: Track | null,
  isPlaying: boolean,
  positionMs: number,
  durationMs: number,
) {
  if (typeof window === "undefined") return;
  if (!track) {
    window.__CMP_PRESENCE__ = null;
    return;
  }

  const durMs = Math.max(0, Math.floor(durationMs > 0 ? durationMs : track.durationMs || 0));
  const posMs = Math.max(0, Math.floor(durMs > 0 ? Math.min(positionMs, durMs) : positionMs));

  window.__CMP_PRESENCE__ = {
    title: track.title,
    artist: track.artist,
    album: track.album ?? "C.M.P Music",
    coverUrl: track.coverUrl ?? "",
    isPlaying,
    positionMs: posMs,
    durationMs: durMs,
    updatedAt: Date.now(),
  };

  if (typeof document !== "undefined" && document.body) {
    document.body.dataset.cmpTitle = track.title;
    document.body.dataset.cmpArtist = track.artist;
    document.body.dataset.cmpAlbum = track.album ?? "C.M.P Music";
    document.body.dataset.cmpCover = track.coverUrl ?? "";
    document.body.dataset.cmpPlaying = isPlaying ? "1" : "0";
    document.body.dataset.cmpPos = String(posMs);
    document.body.dataset.cmpDur = String(durMs);
  }

  if ("mediaSession" in navigator) {
    try {
      navigator.mediaSession.playbackState = isPlaying ? "playing" : "paused";
      if (typeof navigator.mediaSession.setPositionState === "function" && durMs > 0) {
        navigator.mediaSession.setPositionState({
          duration: durMs / 1000,
          playbackRate: 1,
          position: Math.min(posMs / 1000, durMs / 1000),
        });
      }
    } catch {
      // позиция может быть вне диапазона во время переключения трека
    }
  }
}

function dispatchNativePlaying(playing: boolean) {
  if (typeof window === "undefined" || typeof CustomEvent === "undefined") return;
  try {
    window.dispatchEvent(new CustomEvent("cmp:native-playing", { detail: { playing } }));
  } catch {
    // ignore
  }
}

/**
 * Движок для Android-приложения: звук играет нативно через ExoPlayer
 * (playback.media3), поэтому воспроизведение продолжается в фоне и на
 * экране блокировки. JS только управляет плеером и получает позицию.
 */
function createNativeAudioEngine(bridge: CmpNativeBridge): AudioEngine {
  let activeTrack: Track | null = null;
  let nativePosMs = 0;
  let nativeDurMs = 0;
  let nativePlaying = false;
  let targetGain = 0.72 * 0.72;
  let loadSeq = 0;
  let readyResolve: (() => void) | null = null;
  let readyReject: ((err: Error) => void) | null = null;
  let loadTimer = 0;
  let lastErrorAt = 0;
  const timeListeners = new Set<(positionMs: number) => void>();
  const endedListeners = new Set<() => void>();
  const errorListeners = new Set<(message: string) => void>();

  function emitError(message: string) {
    const now = Date.now();
    if (now - lastErrorAt < 1500) return;
    lastErrorAt = now;
    for (const cb of [...errorListeners]) {
      try {
        cb(message);
      } catch {
        // слушатель не должен ломать движок
      }
    }
  }

  function failPendingLoad(message: string): boolean {
    if (!readyReject) return false;
    if (loadTimer) {
      window.clearTimeout(loadTimer);
      loadTimer = 0;
    }
    const reject = readyReject;
    readyResolve = null;
    readyReject = null;
    reject(new Error(message));
    return true;
  }

  function handleEvent(evt: CmpNativeEvent) {
    if (!evt || typeof evt.type !== "string") return;
    switch (evt.type) {
      case "ready": {
        if (typeof evt.durationMs === "number" && evt.durationMs > 0) nativeDurMs = evt.durationMs;
        if (typeof evt.positionMs === "number" && evt.positionMs >= 0) nativePosMs = evt.positionMs;
        if (loadTimer) {
          window.clearTimeout(loadTimer);
          loadTimer = 0;
        }
        const resolve = readyResolve;
        readyResolve = null;
        readyReject = null;
        resolve?.();
        break;
      }
      case "playing": {
        nativePlaying = true;
        publishPresence(activeTrack, true, nativePosMs, nativeDurMs);
        break;
      }
      case "paused": {
        nativePlaying = false;
        publishPresence(activeTrack, false, nativePosMs, nativeDurMs);
        break;
      }
      case "ended": {
        nativePlaying = false;
        publishPresence(activeTrack, false, nativeDurMs, nativeDurMs);
        for (const cb of [...endedListeners]) {
          try {
            cb();
          } catch {
            // ignore
          }
        }
        break;
      }
      case "error": {
        nativePlaying = false;
        const message = evt.message || "native_playback_error";
        if (!failPendingLoad(message)) emitError(message);
        break;
      }
    }
  }

  window.__CMP_NATIVE_EVENT__ = handleEvent;

  try {
    bridge.setVolume(targetGain);
  } catch {
    // ignore
  }

  const poll = window.setInterval(() => {
    try {
      const raw = bridge.getState();
      if (!raw) return;
      const st = JSON.parse(raw) as CmpNativeState;
      if (typeof st.positionMs === "number" && st.positionMs >= 0) nativePosMs = st.positionMs;
      if (typeof st.durationMs === "number" && st.durationMs > 0) nativeDurMs = st.durationMs;
      if (typeof st.playing === "boolean" && st.playing !== nativePlaying) {
        nativePlaying = st.playing;
        publishPresence(activeTrack, st.playing, nativePosMs, nativeDurMs);
        // синхронизируем кнопку play/pause в интерфейсе, если управляли из шторки/с экрана блокировки
        dispatchNativePlaying(st.playing);
      }
      if (nativeDurMs > 0 && st.state === 3) {
        publishPresence(activeTrack, nativePlaying, nativePosMs, nativeDurMs);
      }
      for (const cb of [...timeListeners]) {
        try {
          cb(nativePosMs);
        } catch {
          // ignore
        }
      }
    } catch {
      // мост может быть временно недоступен — просто пропускаем тик
    }
  }, 250);

  return {
    async load(track: Track, autoPlay = true) {
      activeTrack = track;
      const seq = ++loadSeq;
      nativePosMs = 0;
      nativeDurMs = track.durationMs || 0;
      nativePlaying = false;
      publishPresence(track, false, 0, nativeDurMs);

      return new Promise<void>((resolve, reject) => {
        if (loadTimer) {
          window.clearTimeout(loadTimer);
          loadTimer = 0;
        }
        readyResolve = () => {
          if (seq === loadSeq) resolve();
        };
        readyReject = (err) => {
          if (seq === loadSeq) reject(err);
        };
        loadTimer = window.setTimeout(() => {
          if (seq !== loadSeq) return;
          if (loadTimer) loadTimer = 0;
          readyResolve = null;
          readyReject = null;
          reject(new Error("native_timeout"));
        }, 20_000);

        try {
          bridge.setVolume(targetGain);
          let nativeUrl = track.audioUrl;
          if (nativeUrl.startsWith("/") && typeof window !== "undefined" && window.location?.origin) {
            nativeUrl = window.location.origin + nativeUrl;
          }
          bridge.load(
            nativeUrl,
            track.title,
            track.artist,
            track.album ?? "C.M.P Music",
            track.coverUrl ?? "",
            Math.round(track.durationMs || 0),
            autoPlay,
          );
        } catch (err) {
          if (loadTimer) {
            window.clearTimeout(loadTimer);
            loadTimer = 0;
          }
          readyResolve = null;
          readyReject = null;
          reject(err instanceof Error ? err : new Error("native_load_failed"));
        }
      });
    },
    async play() {
      bridge.play();
    },
    async pause() {
      bridge.pause();
    },
    async seek(positionMs: number) {
      const target = Math.max(0, positionMs);
      nativePosMs = target;
      bridge.seek(target);
      publishPresence(activeTrack, nativePlaying, target, nativeDurMs);
    },
    setVolume(volume: number) {
      const clamped = Math.min(1, Math.max(0, volume));
      targetGain = clamped * clamped;
      try {
        bridge.setVolume(targetGain);
      } catch {
        // ignore
      }
    },
    onTimeUpdate(cb) {
      timeListeners.add(cb);
      return () => timeListeners.delete(cb);
    },
    onEnded(cb) {
      endedListeners.add(cb);
      return () => endedListeners.delete(cb);
    },
    onError(cb) {
      errorListeners.add(cb);
      return () => errorListeners.delete(cb);
    },
  };
}

function createHtmlAudioEngine(): AudioEngine {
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

  function currentDurationSec(): number {
    if (Number.isFinite(audio.duration) && audio.duration > 0) return audio.duration;
    return activeTrack ? activeTrack.durationMs / 1000 : 0;
  }

  function publish(isPlaying: boolean) {
    publishPresence(activeTrack, isPlaying, (audio.currentTime || 0) * 1000, currentDurationSec() * 1000);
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

  audio.addEventListener("play", () => publish(true));
  audio.addEventListener("pause", () => publish(false));
  audio.addEventListener("timeupdate", () => publish(!audio.paused));
  audio.addEventListener("ended", () => publish(false));
  audio.addEventListener("error", () => {
    if (hls) return; // ошибки HLS обрабатывает hls.js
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
        try {
          navigator.mediaSession.metadata = new MediaMetadata({
            title: track.title,
            artist: track.artist,
            album: track.album ?? "C.M.P Music",
            artwork: track.coverUrl ? [{ src: track.coverUrl, sizes: "512x512" }] : [],
          });
          navigator.mediaSession.setActionHandler("play", () => void audio.play());
          navigator.mediaSession.setActionHandler("pause", () => audio.pause());
        } catch {
          // ignore
        }
      }

      publish(false);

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
      publish(!audio.paused);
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

export function createWebAudioEngine(): AudioEngine {
  const bridge = typeof window !== "undefined" ? window.CMPNative : undefined;
  if (bridge && typeof bridge.load === "function") {
    try {
      return createNativeAudioEngine(bridge);
    } catch {
      // если нативный мост почему-то не завёлся — работаем как в браузере
    }
  }
  return createHtmlAudioEngine();
}
