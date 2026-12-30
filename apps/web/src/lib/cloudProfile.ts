import { getSupabase, MUSIC_BUCKET } from "./supabase";

export interface CloudProfilePayload {
  name: string;
  bio: string;
  tgChannel: string;
  avatarUrl: string;
  bannerUrl: string;
  followedArtists: string[];
  friends: Array<{ id: string; name: string; favoriteArtist: string }>;
  playCounts: Record<string, number>;
}

export async function fetchCloudProfile(): Promise<Partial<CloudProfilePayload> | null> {
  const supabase = getSupabase();
  if (!supabase) return null;

  const { data: userRes } = await supabase.auth.getUser();
  const user = userRes.user;
  if (!user) return null;

  const { data, error } = await supabase
    .from("profiles")
    .select(
      "username, bio, tg_channel, avatar_url, banner_url, followed_artists, friends, play_counts",
    )
    .eq("id", user.id)
    .maybeSingle();

  if (error || !data) return null;

  return {
    name: typeof data.username === "string" ? data.username : undefined,
    bio: typeof data.bio === "string" ? data.bio : "",
    tgChannel: typeof data.tg_channel === "string" ? data.tg_channel : "",
    avatarUrl: typeof data.avatar_url === "string" ? data.avatar_url : "",
    bannerUrl: typeof data.banner_url === "string" ? data.banner_url : "",
    followedArtists: Array.isArray(data.followed_artists)
      ? (data.followed_artists as string[])
      : [],
    friends: Array.isArray(data.friends)
      ? (data.friends as Array<{ id: string; name: string; favoriteArtist: string }>)
      : [],
    playCounts:
      data.play_counts && typeof data.play_counts === "object"
        ? (data.play_counts as Record<string, number>)
        : {},
  };
}

export async function saveCloudProfile(patch: Partial<CloudProfilePayload>): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) return;

  const { data: userRes } = await supabase.auth.getUser();
  const user = userRes.user;
  if (!user) return;

  const row: Record<string, unknown> = {};
  if (patch.name !== undefined) row.username = patch.name;
  if (patch.bio !== undefined) row.bio = patch.bio;
  if (patch.tgChannel !== undefined) row.tg_channel = patch.tgChannel;
  if (patch.avatarUrl !== undefined) row.avatar_url = patch.avatarUrl;
  if (patch.bannerUrl !== undefined) row.banner_url = patch.bannerUrl;
  if (patch.followedArtists !== undefined) row.followed_artists = patch.followedArtists;
  if (patch.friends !== undefined) row.friends = patch.friends;
  if (patch.playCounts !== undefined) row.play_counts = patch.playCounts;

  if (Object.keys(row).length === 0) return;
  await supabase.from("profiles").update(row).eq("id", user.id);
}

export async function uploadProfileImage(
  file: File,
  kind: "avatar" | "banner",
): Promise<string | null> {
  const supabase = getSupabase();
  if (!supabase) return null;

  const ext = (file.name.split(".").pop() || "png")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  const path = `profiles/${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext || "png"}`;

  const upload = await supabase.storage
    .from(MUSIC_BUCKET)
    .upload(path, file, {
      contentType: file.type || "image/png",
      upsert: false,
    });

  if (upload.error) return null;
  return supabase.storage.from(MUSIC_BUCKET).getPublicUrl(path).data.publicUrl;
}