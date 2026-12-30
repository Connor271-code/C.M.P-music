"use strict";
const presence = new Presence({
    clientId: "1587912039844683919",
});
presence.on("UpdateData", async () => {
    const ds = document.body?.dataset ?? {};
    const title = ds.cmpTitle || "";
    const artist = ds.cmpArtist || "C.M.P Music";
    const album = ds.cmpAlbum || "C.M.P Music";
    const cover = ds.cmpCover || "https://cmp-music.vercel.app/cmp-avatar.png";
    const isPlaying = ds.cmpPlaying === "1";
    const posMs = Number(ds.cmpPos || "0");
    const durMs = Number(ds.cmpDur || "0");
    if (!title) {
        presence.setActivity({
            type: 2,
            details: "C.M.P Music",
            state: "Выбирает трек",
            largeImageKey: "https://cmp-music.vercel.app/cmp-avatar.png",
        });
        return;
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const startSec = nowSec - Math.floor(posMs / 1000);
    const endSec = durMs > 0 ? startSec + Math.floor(durMs / 1000) : undefined;
    presence.setActivity({
        type: 2,
        details: title,
        state: artist,
        largeImageKey: cover.startsWith("http") ? cover : "https://cmp-music.vercel.app/cmp-avatar.png",
        largeImageText: album,
        ...(isPlaying && endSec
            ? { startTimestamp: startSec, endTimestamp: endSec }
            : {}),
    });
});
