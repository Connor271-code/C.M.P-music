import type { Track } from "@cmp-music/player-core";

function drawCmpBadge(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
  ctx.save();
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const angle = ((60 * i - 90) * Math.PI) / 180;
    const x = cx + r * Math.cos(angle);
    const y = cy + r * Math.sin(angle);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = "#14110d";
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = "#d4af6a";
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.54, (42 * Math.PI) / 180, (318 * Math.PI) / 180);
  ctx.strokeStyle = "#fae8b8";
  ctx.lineWidth = 3;
  ctx.stroke();

  for (const dx of [-r * 0.24, 0, r * 0.24]) {
    ctx.beginPath();
    ctx.arc(cx + dx, cy, Math.max(2.5, r / 9), 0, Math.PI * 2);
    ctx.fillStyle = "#fae8b8";
    ctx.fill();
  }
  ctx.restore();
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.closePath();
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

export async function downloadLyricsCard(track: Track, lines: string[]) {
  const w = 1080;
  const h = 1350;
  const frame = 58;
  const cardX = frame;
  const cardY = frame;
  const cardW = w - frame * 2;
  const cardH = h - frame * 2;

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.fillStyle = "#040404";
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  roundRectPath(ctx, cardX, cardY, cardW, cardH, 48);
  ctx.clip();

  const bg = ctx.createRadialGradient(
    cardX + cardW * 0.5,
    cardY + cardH * 0.45,
    40,
    cardX + cardW * 0.5,
    cardY + cardH * 0.45,
    cardH * 0.65,
  );
  bg.addColorStop(0, "#1c1710");
  bg.addColorStop(1, "#0b0a08");
  ctx.fillStyle = bg;
  ctx.fillRect(cardX, cardY, cardW, cardH);

  const pad = 78;
  const headX = cardX + pad;
  const headY = cardY + pad + 14;
  const coverSize = 108;

  const coverImg = track.coverUrl ? await loadImage(track.coverUrl) : null;

  ctx.save();
  roundRectPath(ctx, headX, headY, coverSize, coverSize, 22);
  ctx.fillStyle = "#12100c";
  ctx.fill();
  ctx.clip();
  if (coverImg) {
    const side = Math.min(coverImg.width, coverImg.height);
    const sx = (coverImg.width - side) / 2;
    const sy = (coverImg.height - side) / 2;
    ctx.drawImage(coverImg, sx, sy, side, side, headX, headY, coverSize, coverSize);
  } else {
    ctx.beginPath();
    ctx.arc(headX + coverSize / 2, headY + coverSize / 2, 36, 0, Math.PI * 2);
    ctx.strokeStyle = "#d4af6a";
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(headX + coverSize / 2, headY + coverSize / 2, 16, 0, Math.PI * 2);
    ctx.fillStyle = "#fae8b8";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(headX + coverSize / 2, headY + coverSize / 2, 6, 0, Math.PI * 2);
    ctx.fillStyle = "#12100c";
    ctx.fill();
  }
  ctx.restore();

  ctx.fillStyle = "#f4eee2";
  ctx.font = "700 41px 'Segoe UI', system-ui, sans-serif";
  ctx.fillText(track.title, headX + coverSize + 28, headY + 46);

  ctx.fillStyle = "#9e8e70";
  ctx.font = "400 27px 'Segoe UI', system-ui, sans-serif";
  ctx.fillText(track.artist, headX + coverSize + 28, headY + 86);

  const maxTextW = cardW - pad * 2;
  let fontSize = 54;
  while (fontSize > 30) {
    ctx.font = `700 ${fontSize}px 'Segoe UI', system-ui, sans-serif`;
    const widest = Math.max(...lines.map((l) => ctx.measureText(l).width));
    if (widest <= maxTextW) break;
    fontSize -= 2;
  }

  const goldGrad = ctx.createLinearGradient(headX, cardY + 320, cardX + cardW - pad, cardY + 900);
  goldGrad.addColorStop(0, "#fae8b8");
  goldGrad.addColorStop(0.5, "#d4af6a");
  goldGrad.addColorStop(1, "#8a6830");

  const lineStep = fontSize * 1.62;
  const totalH = lines.length * lineStep;
  const startY = cardY + cardH * 0.5 - totalH * 0.42;

  ctx.fillStyle = goldGrad;
  ctx.font = `700 ${fontSize}px 'Segoe UI', system-ui, sans-serif`;
  lines.forEach((line, idx) => {
    ctx.fillText(line, headX, startY + idx * lineStep);
  });

  const badgeR = 25;
  const footerY = cardY + cardH - pad - badgeR * 2;
  drawCmpBadge(ctx, headX + badgeR, footerY + badgeR, badgeR);

  ctx.fillStyle = goldGrad;
  ctx.font = "700 30px 'Segoe UI', system-ui, sans-serif";
  ctx.fillText("C.M.P", headX + badgeR * 2 + 18, footerY + 35);

  ctx.restore();

  roundRectPath(ctx, cardX, cardY, cardW, cardH, 48);
  ctx.strokeStyle = "rgba(212, 175, 106, 0.38)";
  ctx.lineWidth = 2;
  ctx.stroke();

  const link = document.createElement("a");
  link.download = `cmp-${track.title.replace(/\s+/g, "-").toLowerCase()}.png`;
  link.href = canvas.toDataURL("image/png");
  link.click();
}