import http from "node:http";
import { Client } from "@xhayper/discord-rpc";

const CLIENT_ID = "1587912039844683919";
const PORT = 45821;

const rpc = new Client({ clientId: CLIENT_ID });
let ready = false;
let lastSig = "";

async function applyPresence(state) {
  if (!ready || !state || !state.title) return;

  const nowSec = Math.floor(Date.now() / 1000);
  const startTimestamp = nowSec - Math.floor((state.positionMs || 0) / 1000);
  const endTimestamp =
    state.durationMs > 0
      ? startTimestamp + Math.floor(state.durationMs / 1000)
      : undefined;

  const sig = `${state.title}|${state.artist || ""}|${Math.floor((state.positionMs || 0) / 4000)}`;
  if (sig === lastSig) return;
  lastSig = sig;

  await rpc.user?.setActivity({
    type: 2,
    details: state.title,
    state: state.artist || "C.M.P Music",
    largeImageKey: state.coverUrl?.startsWith("http") ? state.coverUrl : "cmp_logo",
    largeImageText: "C.M.P Music",
    startTimestamp,
    ...(endTimestamp ? { endTimestamp } : {}),
  });
  console.log("В Discord:", state.title, "—", state.artist || "C.M.P Music");
}

const server = http.createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Private-Network", "true");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === "POST" && req.url === "/presence") {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      try {
        const payload = JSON.parse(body);
        void applyPresence(payload);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"ok":true}');
      } catch {
        res.writeHead(400);
        res.end('{"ok":false}');
      }
    });
    return;
  }

  res.writeHead(404);
  res.end();
});

server.listen(PORT, "127.0.0.1", () => {
  console.log("Локальный приёмник Discord RPC слушает 127.0.0.1:" + PORT);
});

rpc.on("ready", () => {
  ready = true;
  console.log("Discord RPC подключён к", rpc.user?.username);
});

rpc.login().catch((err) => {
  console.error("Не удалось подключиться к Discord:", err?.message || err);
});