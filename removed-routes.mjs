/**
 * Template pages removed in plan legal/6.web-cleanup W2. Old links land on the
 * home page instead of a 404; the old move detail URL goes to its successor.
 * `src/lib/__tests__/removed-routes.test.ts` checks this list.
 */
export const REMOVED_ROUTE_REDIRECTS = [
  { source: '/about', destination: '/', permanent: true },
  { source: '/about/:path*', destination: '/', permanent: true },
  { source: '/blog', destination: '/', permanent: true },
  { source: '/blog/:path*', destination: '/', permanent: true },
  { source: '/authors', destination: '/', permanent: true },
  { source: '/authors/:path*', destination: '/', permanent: true },
  { source: '/subscription', destination: '/', permanent: true },
  { source: '/subscription/:path*', destination: '/', permanent: true },
  { source: '/home-2', destination: '/', permanent: true },
  { source: '/home-2/:path*', destination: '/', permanent: true },
  { source: '/stay-categories', destination: '/', permanent: true },
  { source: '/stay-categories/:path*', destination: '/', permanent: true },
  { source: '/stay-categories-map', destination: '/', permanent: true },
  { source: '/stay-categories-map/:path*', destination: '/', permanent: true },
  { source: '/stay-listings', destination: '/', permanent: true },
  { source: '/stay-listings/:handle', destination: '/move-details/:handle', permanent: true },
  { source: '/stay-listings/:handle/:path*', destination: '/', permanent: true },
]
