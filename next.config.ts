import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: [],
  experimental: { agentUpgrade: "security" },
};
export default nextConfig;
