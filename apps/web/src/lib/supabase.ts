import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export const MUSIC_BUCKET = "cmp-music";

let cachedClient: SupabaseClient | null | undefined;

export function getSupabase(): SupabaseClient | null {
  if (cachedClient !== undefined) return cachedClient;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ?? "";
  if (!url.startsWith("http") || !key) {
    cachedClient = null;
    return null;
  }
  cachedClient = createClient(url, key);
  return cachedClient;
}