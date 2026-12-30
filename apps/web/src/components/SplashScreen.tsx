"use client";

import { useEffect, useState } from "react";

export function SplashScreen() {
  const [phase, setPhase] = useState<"show" | "fade" | "done">("show");

  useEffect(() => {
    const t1 = window.setTimeout(() => setPhase("fade"), 9500);
    const t2 = window.setTimeout(() => setPhase("done"), 10000);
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
      className={`flex cursor-pointer flex-col items-center justify-end overflow-hidden bg-[#050402] pb-16 transition-opacity duration-500 ${
        phase === "fade" ? "pointer-events-none opacity-0" : "opacity-100"
      }`}
    >
      <img
        src="/splash-hero.png"
        alt="C.M.P Music"
        className="cmp-splash-photo absolute inset-0 h-full w-full object-cover object-[50%_58%]"
      />
      <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(5,4,2,0.18)_0%,rgba(5,4,2,0.45)_55%,rgba(5,4,2,0.92)_100%)]" />

      <div className="relative z-10 flex flex-col items-center px-6 text-center">
        <div className="cmp-splash-title text-4xl font-extrabold uppercase sm:text-6xl">
          C.M.P Music
        </div>
        <div className="mt-2 text-xs tracking-[0.22em] text-[#fae8b8]/85 uppercase">
          сделано с душой для своих
        </div>
        <div className="mt-6 h-0.5 w-52 overflow-hidden rounded-full bg-[#fae8b8]/20">
          <div className="cmp-splash-bar h-full w-full bg-gradient-to-r from-[#b87b16] via-[#fae8b8] to-[#f7c948]" />
        </div>
      </div>
    </div>
  );
}