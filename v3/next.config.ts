import type { NextConfig } from 'next';

const isGitHubPages = process.env.NEXT_GITHUB_PAGES === '1';

const nextConfig: NextConfig = {
  ...(isGitHubPages
    ? {
      output: 'export' as const,
      trailingSlash: true,
      basePath: '/timetablemeda',
      env: { NEXT_PUBLIC_BASE_PATH: '/timetablemeda' },
    }
    : {}),
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
