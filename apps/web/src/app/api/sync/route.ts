import { NextResponse } from "next/server";
import { getSupabase } from "@/lib/supabase";

export const dynamic = "force-dynamic";

export interface SyncSnapshot {
  trackKey: string;
  title: string;
  artist: string;
  positionMs: number;
  durationMs: number;
  deviceId: string;
  deviceLabel: string;
  updatedAt: number;
}

const ROOM_ID = "default";
const globalForSync = globalThis as unknown as {
  cmpSyncState?: SyncSnapshot | null;
};

export async function GET() {
  const supabase = getSupabase();
  if (supabase) {
    const { data, error } = await supabase
      .from("playback_state")
      .select("*")
      .eq("id", ROOM_ID)
      .maybeSingle();

    if (!error && data) {
      const state: SyncSnapshot = {
        trackKey: data.track_key,
        title: data.title,
        artist: data.artist,
        positionMs: data.position_ms,
        durationMs: data.duration_ms,
        deviceId: data.device_id,
        deviceLabel: data.device_label,
        updatedAt: new Date(data.updated_at).getTime(),
      };
      return NextResponse.json({ state });
    }
  }

  return NextResponse.json({ state: globalForSync.cmpSyncState ?? null });
}

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as Partial<SyncSnapshot>;
    if (!body.title || !body.deviceId || typeof body.positionMs !== "number") {
      return NextResponse.json({ error: "invalid payload" }, { status: 400 });
    }

    const snapshot: SyncSnapshot = {
      trackKey: String(body.trackKey ?? `${body.artist ?? ""}::${body.title}`).toLowerCase(),
      title: String(body.title),
      artist: String(body.artist ?? ""),
      positionMs: Math.max(0, Math.floor(body.positionMs)),
      durationMs: Math.max(0, Math.floor(body.durationMs ?? 0)),
      deviceId: String(body.deviceId),
      deviceLabel: String(body.deviceLabel ?? "Устройство"),
      updatedAt: Date.now(),
    };

    const supabase = getSupabase();
    if (supabase) {
      await supabase.from("playback_state").upsert({
        id: ROOM_ID,
        track_key: snapshot.trackKey,
        title: snapshot.title,
        artist: snapshot.artist,
        position_ms: snapshot.positionMs,
        duration_ms: snapshot.durationMs,
        device_id: snapshot.deviceId,
        device_label: snapshot.deviceLabel,
        updated_at: new Date(snapshot.updatedAt).toISOString(),
      });
    }

    globalForSync.cmpSyncState = snapshot;
    return NextResponse.json({ state: snapshot });
  } catch {
    return NextResponse.json({ error: "bad json" }, { status: 400 });
  }
}