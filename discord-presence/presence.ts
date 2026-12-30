const presence = new Presence({
  clientId: "1587912039844683919",
});

interface CmpPresence {
  title: string;
  artist: string;
  album: string;
  coverUrl: string;
  isPlaying: boolean;
  positionMs: number;
  durationMs: number;
}

presence.on("UpdateData", async () => {
  const state = (window as unknown as { __CMP_PRESENCE__?: CmpPresence | null })
    .__CMP_PRESENCE__;

  if (!state || !state.title) {
    presence.setActivity({
      type: ActivityType.Listening,
      details: "C.M.P Music",
      state: "Выбирает трек",
      largeImageKey: "https://cmp-music.vercel.app/cmp-avatar.png",
    });
    return;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const startSec = nowSec - Math.floor(state.positionMs / 1000);
  const endSec =
    state.durationMs > 0
      ? startSec + Math.floor(state.durationMs / 1000)
      : undefined;

  presence.setActivity({
    type: ActivityType.Listening,
    details: state.title,
    state: state.artist || "C.M.P Music",
    largeImageKey: state.coverUrl || "https://cmp-music.vercel.app/cmp-avatar.png",
    largeImageText: state.album || "C.M.P Music",
    ...(state.isPlaying && endSec
      ? { startTimestamp: startSec, endTimestamp: endSec }
      : {}),
  });
});