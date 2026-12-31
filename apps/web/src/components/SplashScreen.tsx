"use client";

import { useEffect, useState } from "react";

const BRAND_TITLE = "C.M.P Music";

export function SplashScreen() {
  const [phase, setPhase] = useState<"show" | "fade" | "done">("show");

  useEffect(() => {
    const t1 = window.setTimeout(() => setPhase("fade"), 5500);
    const t2 = window.setTimeout(() => setPhase("done"), 6000);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, []);

  if (phase === "done") return null;

  return (
    <div
      onClick={() => setPhase("done")}
      style={{ position: "fixed", inset: 0, zIndex: 10000 }}
      className={`flex cursor-pointer flex-col items-center justify-end overflow-hidden bg-[#050402] pb-14 transition-opacity duration-500 ${
        phase === "fade" ? "pointer-events-none opacity-0" : "opacity-100"
      }`}
    >
      <img
        src="/splash-hero.png"
        alt="C.M.P Music"
        className="absolute inset-0 h-full w-full object-cover object-[50%_38%] transition-transform duration-[6000ms] ease-out"
      />
      <img
        src="/splash-hero.png"
        alt="C.M.P Music"
        className="absolute inset-0 h-full w-full object-cover object-[50%_38%] transition-transform duration-[6000ms] ease-out cmp-splash-chest" aria-hidden="true"
      />
      <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(5,4,2,0.14)_0%,rgba(5,4,2,0.40)_54%,rgba(5,4,2,0.93)_100%)]" />

      <div className="relative z-10 flex flex-col items-center px-6 text-center">
        <div className="flex items-center justify-center gap-3.5 sm:gap-4">
          <div className="relative h-12 w-12 shrink-0 sm:h-16 sm:w-16">
            <span className="cmp-logo-ring" />
            <span className="cmp-logo-ring cmp-logo-ring-delayed" />
            <img
              src="/cmp-avatar.png"
              alt="C.M.P"
              className="cmp-yt-logo h-full w-full rounded-full border-2 border-[#fff2be] object-cover"
            />
          </div>

          <div
            aria-label={BRAND_TITLE}
            className="relative flex items-center overflow-hidden py-1 text-3xl font-extrabold tracking-wider uppercase sm:text-5xl"
            style={{ perspective: "600px" }}
          >
            {Array.from(BRAND_TITLE).map((ch, idx) => (
              <span
                key={`${ch}-${idx}`}
                className="cmp-yt-letter"
                style={{ animationDelay: `${0.32 + idx * 0.065}s` }}
              >
                {ch === " " ? "\u00A0" : ch}
              </span>
            ))}
            <span className="cmp-word-sweep" />
          </div>
        </div>

        <div className="cmp-yt-subtitle mt-2.5 text-xs tracking-[0.22em] text-[#fae8b8]/90 uppercase">
          сделано с душой для своих
        </div>

        <div className="mt-5 h-0.5 w-56 overflow-hidden rounded-full bg-[#fae8b8]/20">
          <div className="cmp-splash-bar h-full w-full bg-gradient-to-r from-[#b87b16] via-[#fff2be] to-[#f7c948]" />
        </div>
      </div>
    </div>
  );
}