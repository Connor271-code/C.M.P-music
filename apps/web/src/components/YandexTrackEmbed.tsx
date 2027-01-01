"use client";

type YandexTrackEmbedProps = {
  embedUrl?: string | null;
  title?: string;
};

export function YandexTrackEmbed({ embedUrl, title }: YandexTrackEmbedProps) {
  if (!embedUrl) return null;

  return (
    <div className="w-full max-w-md overflow-hidden rounded-xl border border-amber-500/25 bg-black/70">
      <iframe
        src={embedUrl}
        title={title ? `Яндекс Музыка: ${title}` : "Плеер Яндекс Музыки"}
        width="100%"
        height="64"
        frameBorder="0"
        allow="autoplay; clipboard-write; encrypted-media"
        style={{ border: "none", width: "100%", height: "64px", display: "block" }}
      />
    </div>
  );
}
