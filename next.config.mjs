// Sentry v11 ships its build wrapper from the /config subpath.
import { withSentryConfig } from '@sentry/nextjs/config'

import { REMOVED_ROUTE_REDIRECTS } from './removed-routes.mjs'

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: false,
  async redirects() {
    return REMOVED_ROUTE_REDIRECTS
  },
  // The driver's live profile subscription (plan pickltmobile/.agent/plans/
  // migration/1 T2) needs the mover_profiles collection id in the browser.
  // It is an id, not a secret: derive it from the server variable so no
  // deployment needs a second copy of it.
  env: {
    NEXT_PUBLIC_COLLECTION_MOVER_PROFILES: process.env.APPWRITE_COLLECTION_MOVER_PROFILES || '',
  },
  images: {
    minimumCacheTTL: 2678400 * 6, // 3 months
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'images.pexels.com',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'images.unsplash.com',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'a0.muscache.com',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'www.gstatic.com',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'fra.cloud.appwrite.io',
        port: '',
        pathname: '/**',
      },
      // Self-hosted Appwrite (plan pickltmobile/.agent/plans/migration/0):
      // files stored after the move carry this host.
      {
        protocol: 'https',
        hostname: 'api.picklte.com',
        port: '',
        pathname: '/v1/storage/**',
      },
    ],
  },
}

// Sentry (plan pickltmobile/.agent/plans/sentry.md): EU region; source maps
// upload only when SENTRY_AUTH_TOKEN is set (a Vercel env var, never in the
// repo); browser reports tunnel through /monitoring on our own domain.
export default withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG || 'picklte',
  project: 'picklte-web',
  sentryUrl: 'https://de.sentry.io/',
  silent: !process.env.CI,
  widenClientFileUpload: true,
  tunnelRoute: '/monitoring',
})
