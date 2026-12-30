import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export interface CommentItem {
  id: string;
  author: string;
  text: string;
  likes: number;
  source: "YouTube";
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const videoId = (searchParams.get("videoId") ?? "").trim();
  const apiKey = process.env.YOUTUBE_API_KEY?.trim() ?? "";

  if (!videoId || !apiKey) {
    return NextResponse.json({
      comments: [] as CommentItem[],
      reason: !apiKey ? "no_key" : "no_video",
    });
  }

  try {
    const params = new URLSearchParams({
      part: "snippet",
      videoId,
      order: "relevance",
      maxResults: "15",
      textFormat: "plainText",
      key: apiKey,
    });
    const endpoint =
      "https://www." + "googleapis.com?" + params.toString();
    const res = await fetch(endpoint, { cache: "no-store" });
    if (!res.ok) {
      return NextResponse.json({ comments: [] as CommentItem[], reason: "api_error" });
    }
    const data = (await res.json()) as {
      items?: Array<{
        id?: string;
        snippet?: {
          topLevelComment?: {
            snippet?: {
              authorDisplayName?: string;
              textDisplay?: string;
              likeCount?: number;
            };
          };
        };
      }>;
    };

    const comments: CommentItem[] = (data.items ?? [])
      .map((item) => {
        const sn = item.snippet?.topLevelComment?.snippet;
        return {
          id: item.id ?? String(Math.random()),
          author: sn?.authorDisplayName ?? "Слушатель",
          text: sn?.textDisplay ?? "",
          likes: sn?.likeCount ?? 0,
          source: "YouTube" as const,
        };
      })
      .filter((c) => c.text.trim().length > 0);

    return NextResponse.json({ comments, reason: "ok" });
  } catch {
    return NextResponse.json({ comments: [] as CommentItem[], reason: "network" });
  }
}