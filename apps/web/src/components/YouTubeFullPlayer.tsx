"use client";

import { useEffect, useRef } from "react";

interface YtPlayerInstance {
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  setVolume: (vol: number) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  destroy: () => void;
}

interface YtNamespace {
  Player: new (
    el: HTMLElement,
    opts: {
      videoId: string;
      width?: string;
      height?: string;
      playerVars?: Record<string, number | string>;
      events?: {
        onReady?: (e: { target: YtPlayerInstance }) => void;
        onStateChange?: (e: { data: number }) => void;
        onError?: () => void;
      };
    },
  ) => YtPlayerInstance;
}

declare global {
  interface Window {
    YT?: YtNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

export function loadYtApiWithTimeout(timeoutMs = 3500): Promise<YtNamespace | null> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val: YtNamespace | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(val);
    };

    const timer = window.setTimeout(() => finish(null), timeoutMs);
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      finish(window.YT ?? null);
    };

    if (!document.querySelector('script[src*="iframe_api"]')) {
      const tag = document.createElement("script");
      tag.src = "https://www." + "youtube.com" + "/iframe_api";
      tag.onerror = () => finish(null);
      document.head.appendChild(tag);
    }
  });
}

interface Props {
  videoId: string;
  volume: number;
  command: { seq: number; type: "play" | "pause" | "seek"; posMs?: number } | null;
  onProgress: (posMs: number, durationMs: number, playing: boolean) => void;
  onEnded: () => void;
  onFallback: () => void;
}

export function YouTubeFullPlayer({
  videoId,
  volume,
  command,
  onProgress,
  onEnded,
  onFallback,
}: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<YtPlayerInstance | null>(null);
  const playingRef = useRef(false);
  const wantPlayRef = useRef(true);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;

    void loadYtApiWithTimeout(3500).then((YT) => {
      if (!YT) { onFallback(); return; }
      if (cancelled || !hostRef.current) return;
      hostRef.current.innerHTML = "";
      const mount = document.createElement("div");
      hostRef.current.appendChild(mount);

      const player = new YT.Player(mount, {
        videoId,
        width: "100%",
        height: "100%",
        playerVars: { autoplay: 1, playsinline: 1, rel: 0, modestbranding: 1 },
        events: {
          onReady: (e) => {
            e.target.setVolume(Math.round(volume * 100));
            e.target.playVideo();
          },
          onStateChange: (e) => {
            if (e.data === 1) {
              playingRef.current = true;
              if ("mediaSession" in navigator) {
                navigator.mediaSession.playbackState = "playing";
              }
            } else if (e.data === 2) {
              playingRef.current = false;
              if (document.hidden && wantPlayRef.current) {
                window.setTimeout(() => {
                  if (wantPlayRef.current) {
                    instanceRef.current?.playVideo?.();
                  }
                }, 120);
              } else if ("mediaSession" in navigator) {
                navigator.mediaSession.playbackState = "paused";
              }
            } else if (e.data === 0) {
              playingRef.current = false;
              onEnded();
            }
          },
          onError: () => onFallback(),
        },
      });
      instanceRef.current = player;

      timer = window.setInterval(() => {
        const p = instanceRef.current;
        if (!p || typeof p.getCurrentTime !== "function") return;
        const pos = Math.floor((p.getCurrentTime() || 0) * 1000);
        const dur = Math.floor((p.getDuration() || 0) * 1000);
        onProgress(pos, dur, playingRef.current);
      }, 400);
    });

    return () => {
      cancelled = true;
      if (timer) window.clearInterval(timer);
      instanceRef.current?.destroy();
      instanceRef.current = null;
    };
  }, [videoId]);

  useEffect(() => {
    instanceRef.current?.setVolume?.(Math.round(volume * 100));
  }, [volume]);

  useEffect(() => {
    const p = instanceRef.current;
    if (!command || !p) return;
    if (command.type === "play") { wantPlayRef.current = true; p.playVideo?.(); }
    if (command.type === "pause") { wantPlayRef.current = false; p.pauseVideo?.(); }
    if (command.type === "seek" && typeof command.posMs === "number") {
      p.seekTo?.(command.posMs / 1000, true);
    }
  }, [command]);

  return <div ref={hostRef} className="h-full w-full" />;
}