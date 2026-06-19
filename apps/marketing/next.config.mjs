/** @type {import('next').NextConfig} */
const nextConfig = {
  // Static export — the whole point of the marketing carve-out. Produces a
  // plain `out/` dir of HTML/CSS/JS that deploys to Firebase Hosting,
  // decoupled from apps/web's App Hosting (frameworks) deploy.
  output: 'export',

  // `next/image` has no optimizer server in a static export, so serve images
  // as-is. The marketing site only uses small static assets (logo/icons).
  images: {
    unoptimized: true,
  },

  typescript: {
    ignoreBuildErrors: false,
  },
};

export default nextConfig;
