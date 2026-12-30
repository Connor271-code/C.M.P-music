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

export function createWebAudioEngine(): AudioEngine {
  const audio = new Audio();
  audio.preload = "auto";
  audio.preservesPitch = true;

  let activeTrack: Track | null = null;
  let audioCtx: AudioContext | null = null;
  let gainNode: GainNode | null = null;
  let targetGain = 0.72;

  function publishPresence(isPlaying: boolean) {
    if (typeof window === "undefined") return;
    if (!activeTrack) {
      window.__CMP_PRESENCE__ = null;
      return;
    }

    const durationSec = Number.isFinite(audio.duration) && audio.duration > 0
      ? audio.duration
      : activeTrack.durationMs / 1000;
    const positionSec = Math.min(Math.max(0, audio.currentTime || 0), durationSec || 0);

    window.__CMP_PRESENCE__ = {
      title: activeTrack.title,
      artist: activeTrack.artist,
      album: activeTrack.album ?? "C.M.P Music",
      coverUrl: activeTrack.coverUrl ?? "",
      isPlaying,
      positionMs: Math.floor(positionSec * 1000),
      durationMs: Math.floor(durationSec * 1000),
      updatedAt: Date.now(),
    };

    if (typeof document !== "undefined" && document.body) {
      document.body.dataset.cmpTitle = activeTrack.title;
      document.body.dataset.cmpArtist = activeTrack.artist;
      document.body.dataset.cmpAlbum = activeTrack.album ?? "C.M.P Music";
      document.body.dataset.cmpCover = activeTrack.coverUrl ?? "";
      document.body.dataset.cmpPlaying = isPlaying ? "1" : "0";
      document.body.dataset.cmpPos = String(Math.floor(positionSec * 1000));
      document.body.dataset.cmpDur = String(Math.floor(durationSec * 1000));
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
          // пропускаем до полной загрузки метаданных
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

  return {
    async load(track: Track, autoPlay = true) {
      activeTrack = track;
      audio.pause();
      audio.currentTime = 0;
      audio.src = track.audioUrl;
      audio.load();

      if (typeof document !== "undefined" && document.body) {
      document.body.dataset.cmpTitle = activeTrack.title;
      document.body.dataset.cmpArtist = activeTrack.artist;
      document.body.dataset.cmpAlbum = activeTrack.album ?? "C.M.P Music";
      document.body.dataset.cmpCover = activeTrack.coverUrl ?? "";
      document.body.dataset.cmpPlaying = isPlaying ? "1" : "0";
      document.body.dataset.cmpPos = String(Math.floor(positionSec * 1000));
      document.body.dataset.cmpDur = String(Math.floor(durationSec * 1000));
    }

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
      if (autoPlay) {
        ensureAudioGraph();
        await audio.play();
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
  };
}