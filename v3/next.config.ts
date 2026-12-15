import type { NextConfig } from 'next';
import createBundleAnalyzer from '@next/bundle-analyzer';

const withBundleAnalyzer = createBundleAnalyzer({
  enabled: process.env.ANALYZE === 'true',
});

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

export default withBundleAnalyzer(nextConfig);
