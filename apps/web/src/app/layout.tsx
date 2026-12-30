import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "C.M.P Music",
  description: "Чёрно-золотой плеер для веба, ПК и Android",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ru">
      <body className="min-h-screen bg-[#060605] text-[#f4eee2] antialiased">
        {children}
      </body>
    </html>
  );
}
