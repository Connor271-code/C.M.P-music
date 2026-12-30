import type { AudioEngine, Track } from "./index";

export function createWebAudioEngine(): AudioEngine {
  const audio = new Audio();
  audio.preload = "auto";
  audio.preservesPitch = true;

  let audioCtx: AudioContext | null = null;
  let gainNode: GainNode | null = null;
  let targetGain = 0.72;

  function ensureAudioGraph() {
    if (audioCtx) {
      if (audioCtx.state === "suspended") {
        void audioCtx.resume();
      }
      return;
    }
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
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

  return {
    async load(track: Track, autoPlay = true) {
      audio.pause();
      audio.currentTime = 0;
      audio.src = track.audioUrl;
      audio.load();
      if ("mediaSession" in navigator) {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: track.title,
          artist: track.artist,
          album: track.album ?? "C.M.P Music",
          artwork: track.coverUrl ? [{ src: track.coverUrl, sizes: "512x512" }] : [],
        });
      }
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