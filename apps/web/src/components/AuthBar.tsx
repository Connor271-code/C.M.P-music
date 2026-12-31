"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { Track } from "@cmp-music/player-core";
import { getSupabase } from "../lib/supabase";

interface UserProfile {
  id: string;
  email: string;
  username: string;
  role: "user" | "admin";
}

interface AuthBarProps {
  tracks: Track[];
  onTrackDeleted: (trackId: string) => void;
}

export function AuthBar({ tracks, onTrackDeleted }: AuthBarProps) {
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [mounted, setMounted] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [nickOpen, setNickOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [mode, setMode] = useState<"login" | "register">("login");
  const [usernameInput, setUsernameInput] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  async function loadCurrentProfile() {
    const supabase = getSupabase();
    if (!supabase) return;
    const { data: userRes } = await supabase.auth.getUser();
    const user = userRes.user;
    if (!user) {
      setProfile(null);
      return;
    }
    const { data: row } = await supabase
      .from("profiles")
      .select("id, email, username, role")
      .eq("id", user.id)
      .maybeSingle();

    const metaNick =
      typeof user.user_metadata?.username === "string"
        ? user.user_metadata.username.trim()
        : "";

    const userEmail = (row?.email || user.email || "").trim();
    const isOwner = userEmail.toLowerCase() === "connor.morris.0207@gmail.com";

    if (row) {
      setProfile({
        id: row.id,
        email: userEmail,
        username: row.username || metaNick || "Слушатель",
        role: row.role === "admin" || isOwner ? "admin" : "user",
      });
    } else {
      setProfile({
        id: user.id,
        email: userEmail,
        username: metaNick || "Слушатель",
        role: isOwner ? "admin" : "user",
      });
    }
  }

  useEffect(() => {
    setMounted(true);
    void loadCurrentProfile();
    const supabase = getSupabase();
    if (!supabase) return;
    const { data: sub } = supabase.auth.onAuthStateChange(() => {
      void loadCurrentProfile();
    });
    return () => sub.subscription.unsubscribe();
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const supabase = getSupabase();
    if (!supabase) {
      setStatus("Supabase не подключён");
      return;
    }
    setBusy(true);
    setStatus("");
    try {
      if (mode === "register") {
        const cleanNick = usernameInput.trim();
        if (cleanNick.length < 2) {
          setStatus("Введи никнейм (от 2 символов)");
          return;
        }
        const { error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: { data: { username: cleanNick } },
        });
        if (error) {
          setStatus(error.message);
        } else {
          setStatus("Аккаунт создан — подтверди почту из письма");
          await loadCurrentProfile();
        }
      } else {
        const { error } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        if (error) {
          setStatus(error.message);
        } else {
          setModalOpen(false);
          setEmail("");
          setPassword("");
          await loadCurrentProfile();
        }
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSocialAuth(kind: "google" | "yandex" | "vk" | "telegram") {
    const supabase = getSupabase();
    if (!supabase) {
      setStatus("Supabase не подключён");
      return;
    }
    setBusy(true);
    setStatus("");
    try {
      if (kind === "google") {
        const { error } = await supabase.auth.signInWithOAuth({
          provider: "google",
          options: { redirectTo: window.location.origin },
        });
        if (error) setStatus(error.message);
        return;
      }

      const customMap = {
        yandex: {
          label: "Яндекс ID",
          provider: process.env.NEXT_PUBLIC_OAUTH_YANDEX?.trim() ?? "",
        },
        vk: {
          label: "VK ID",
          provider: process.env.NEXT_PUBLIC_OAUTH_VK?.trim() ?? "",
        },
        telegram: {
          label: "Telegram",
          provider: process.env.NEXT_PUBLIC_OAUTH_TELEGRAM?.trim() ?? "",
        },
      } as const;

      const target = customMap[kind];
      if (!target.provider) {
        setStatus(
          `Подключи ${target.label} в Supabase (Custom OAuth/OIDC) и задай NEXT_PUBLIC_OAUTH_${kind.toUpperCase()} в Vercel`,
        );
        return;
      }

      const { error } = await supabase.auth.signInWithOAuth({
        provider: target.provider as "google",
        options: { redirectTo: window.location.origin },
      });
      if (error) setStatus(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveNick(e: React.FormEvent) {
    e.preventDefault();
    const supabase = getSupabase();
    const cleanNick = usernameInput.trim();
    if (!supabase || !profile || cleanNick.length < 2) return;
    setBusy(true);
    try {
      await supabase.from("profiles").update({ username: cleanNick }).eq("id", profile.id);
      await supabase.auth.updateUser({ data: { username: cleanNick } });
      setProfile({ ...profile, username: cleanNick });
      setNickOpen(false);
    } finally {
      setBusy(false);
    }
  }

  async function handleSignOut() {
    const supabase = getSupabase();
    if (!supabase) return;
    await supabase.auth.signOut();
    setProfile(null);
    setAdminOpen(false);
    setNickOpen(false);
  }

  async function handleDeleteTrack(track: Track) {
    const supabase = getSupabase();
    if (supabase) {
      await supabase.from("tracks").delete().eq("id", track.id);
    }
    onTrackDeleted(track.id);
  }

  const modals = mounted
    ? createPortal(
        <>
          {modalOpen && (
            <div className="cmp-modal-overlay flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
              <form
                onSubmit={(e) => void handleSubmit(e)}
                className="w-full max-w-sm space-y-3 rounded-2xl border border-[#d4af6a]/45 bg-[#0e0b06] p-5 shadow-2xl"
              >
                <div className="flex items-center justify-between">
                  <div className="flex gap-3 text-xs font-bold">
                    <button
                      type="button"
                      onClick={() => setMode("login")}
                      className={mode === "login" ? "text-[#fae8b8]" : "text-[#9e8e70]"}
                    >
                      Вход
                    </button>
                    <button
                      type="button"
                      onClick={() => setMode("register")}
                      className={mode === "register" ? "text-[#fae8b8]" : "text-[#9e8e70]"}
                    >
                      Регистрация
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setModalOpen(false)}
                    className="text-xs text-[#9e8e70] hover:text-[#f4eee2]"
                  >
                    ✕
                  </button>
                </div>

                {mode === "register" && (
                  <input
                    type="text"
                    required
                    minLength={2}
                    maxLength={24}
                    value={usernameInput}
                    onChange={(e) => setUsernameInput(e.target.value)}
                    placeholder="Никнейм"
                    className="w-full rounded-xl border border-[#d4af6a]/30 bg-[#080705] px-3.5 py-2 text-xs text-[#f4eee2] outline-none focus:border-[#fae8b8]"
                  />
                )}

                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="Email"
                  className="w-full rounded-xl border border-[#d4af6a]/30 bg-[#080705] px-3.5 py-2 text-xs text-[#f4eee2] outline-none focus:border-[#fae8b8]"
                />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Пароль (от 6 символов)"
                  className="w-full rounded-xl border border-[#d4af6a]/30 bg-[#080705] px-3.5 py-2 text-xs text-[#f4eee2] outline-none focus:border-[#fae8b8]"
                />

                {status && <p className="text-[11px] text-[#d4af6a]">{status}</p>}

                <button
                  type="submit"
                  disabled={busy}
                  className="w-full rounded-full bg-gradient-to-r from-[#fae8b8] via-[#d4af6a] to-[#a8823c] py-2 text-xs font-bold text-[#0a0907] disabled:opacity-50"
                >
                  {busy ? "Подожди..." : mode === "login" ? "Войти" : "Создать аккаунт"}
                </button>

                <div className="pt-1">
                  <div className="mb-2 flex items-center gap-2 text-[10px] uppercase tracking-wider text-[#9e8e70]">
                    <span className="h-px flex-1 bg-[#d4af6a]/20" />
                    <span>или через</span>
                    <span className="h-px flex-1 bg-[#d4af6a]/20" />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleSocialAuth("google")}
                      className="rounded-xl border border-[#d4af6a]/30 bg-[#141009] px-3 py-2 text-xs font-medium text-[#f4eee2] transition hover:border-[#fae8b8] disabled:opacity-50"
                    >
                      Google
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleSocialAuth("yandex")}
                      className="rounded-xl border border-[#d4af6a]/30 bg-[#141009] px-3 py-2 text-xs font-medium text-[#f4eee2] transition hover:border-[#fae8b8] disabled:opacity-50"
                    >
                      Яндекс
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleSocialAuth("vk")}
                      className="rounded-xl border border-[#d4af6a]/30 bg-[#141009] px-3 py-2 text-xs font-medium text-[#f4eee2] transition hover:border-[#fae8b8] disabled:opacity-50"
                    >
                      VK
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleSocialAuth("telegram")}
                      className="rounded-xl border border-[#d4af6a]/30 bg-[#141009] px-3 py-2 text-xs font-medium text-[#f4eee2] transition hover:border-[#fae8b8] disabled:opacity-50"
                    >
                      Telegram
                    </button>
                  </div>
                </div>
              </form>
            </div>
          )}

          {nickOpen && profile && (
            <div className="cmp-modal-overlay flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
              <form
                onSubmit={(e) => void handleSaveNick(e)}
                className="w-full max-w-xs space-y-3 rounded-2xl border border-[#d4af6a]/45 bg-[#0e0b06] p-5 shadow-2xl"
              >
                <div className="flex items-center justify-between">
                  <div className="text-xs font-bold text-[#fae8b8]">Сменить никнейм</div>
                  <button
                    type="button"
                    onClick={() => setNickOpen(false)}
                    className="text-xs text-[#9e8e70] hover:text-[#f4eee2]"
                  >
                    ✕
                  </button>
                </div>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={24}
                  value={usernameInput}
                  onChange={(e) => setUsernameInput(e.target.value)}
                  placeholder="Новый ник"
                  className="w-full rounded-xl border border-[#d4af6a]/30 bg-[#080705] px-3.5 py-2 text-xs text-[#f4eee2] outline-none focus:border-[#fae8b8]"
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full rounded-full bg-gradient-to-r from-[#fae8b8] via-[#d4af6a] to-[#a8823c] py-2 text-xs font-bold text-[#0a0907] disabled:opacity-50"
                >
                  Сохранить
                </button>
              </form>
            </div>
          )}

          {adminOpen && profile?.role === "admin" && (
            <div className="cmp-modal-overlay flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
              <div className="flex max-h-[80vh] w-full max-w-lg flex-col rounded-2xl border border-[#fae8b8]/55 bg-[#0e0b06] p-5 shadow-2xl">
                <div className="mb-3 flex items-center justify-between border-b border-[#d4af6a]/20 pb-2">
                  <div className="text-sm font-bold text-[#fae8b8]">
                    Панель админа · треков: {tracks.length}
                  </div>
                  <button
                    type="button"
                    onClick={() => setAdminOpen(false)}
                    className="text-xs text-[#9e8e70] hover:text-[#f4eee2]"
                  >
                    ✕
                  </button>
                </div>

                <div className="space-y-2 overflow-y-auto pr-1">
                  {tracks.length === 0 ? (
                    <p className="py-6 text-center text-xs text-[#9e8e70]">
                      В базе пока нет треков
                    </p>
                  ) : (
                    tracks.map((track) => (
                      <div
                        key={track.id}
                        className="flex items-center justify-between gap-3 rounded-xl border border-[#d4af6a]/20 bg-[#141009] px-3 py-2"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold text-[#f4eee2]">
                            {track.title}
                          </div>
                          <div className="truncate text-[11px] text-[#9e8e70]">{track.artist}</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleDeleteTrack(track)}
                          className="shrink-0 rounded-full border border-red-400/40 px-2.5 py-1 text-[11px] text-red-300 hover:border-red-300"
                        >
                          Удалить
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
        </>,
        document.body,
      )
    : null;

  return (
    <>
      {profile ? (
        <div className="flex items-center gap-2">
          {profile.role === "admin" && (
            <button
              type="button"
              onClick={() => setAdminOpen((v) => !v)}
              className="rounded-full border border-[#fae8b8] bg-[#2a200d] px-3 py-1.5 text-xs font-bold text-[#fae8b8]"
            >
              Админ
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setUsernameInput(profile.username);
              setNickOpen(true);
            }}
            title="Нажми, чтобы сменить ник"
            className="rounded-full border border-[#d4af6a]/35 bg-[#14110d] px-3 py-1.5 text-xs font-medium text-[#fae8b8] hover:border-[#fae8b8]"
          >
            {profile.username}
          </button>
      <button
        type="button"
        onClick={() => window.dispatchEvent(new CustomEvent("cmp:open-profile"))}
        className="shrink-0 rounded-full border border-[#d4af6a]/45 bg-[#1b150b] px-3.5 py-1.5 text-xs font-medium text-[#fae8b8] transition hover:border-[#fae8b8] active:scale-95"
      >
        Профиль
      </button>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            className="rounded-full border border-[#d4af6a]/25 bg-[#14110d] px-2.5 py-1.5 text-xs text-[#9e8e70] hover:text-[#f4eee2]"
          >
            Выйти
          </button>
        </div>
      ) : (
      <div className="flex shrink-0 items-center gap-2">
<button
        type="button"
        onClick={() => window.dispatchEvent(new CustomEvent("cmp:open-profile"))}
        className="shrink-0 rounded-full border border-[#d4af6a]/45 bg-[#1b150b] px-3.5 py-1.5 text-xs font-medium text-[#fae8b8] transition hover:border-[#fae8b8] active:scale-95"
      >
        Профиль
      </button>
        <button
          type="button"
          onClick={() => {
            setStatus("");
            setModalOpen(true);
          }}
          className="rounded-full border border-[#d4af6a]/45 bg-[#14110d] px-3.5 py-2 text-xs font-medium text-[#fae8b8] hover:border-[#fae8b8]"
        >
          Войти
        </button>
</div>
      )}
      {modals}
    </>
  );
}
