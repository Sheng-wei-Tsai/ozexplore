import type { NextConfig } from "next";

const api = process.env.OZEXPLORE_API ?? "http://127.0.0.1:8080";

const nextConfig: NextConfig = {
  async rewrites() {
    return [
      { source: "/tiles/:path*", destination: `${api}/tiles/:path*` },
      { source: "/search", destination: `${api}/search` },
      { source: "/deposits/:path*", destination: `${api}/deposits/:path*` },
    ];
  },
};

export default nextConfig;
