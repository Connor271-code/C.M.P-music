/** @type {import('next').NextConfig} */
const nextConfig = {
  images: { unoptimized: true },
  transpilePackages: ["@cmp-music/player-core"],
};

export default nextConfig;