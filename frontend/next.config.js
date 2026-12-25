// Next.js default html-limited bots + Facebot/Messenger/Telegram (OG must be in <head>, not streamed to body)
const HTML_LIMITED_BOTS =
  /[\w-]+-Google|Google-[\w-]+|Chrome-Lighthouse|Slurp|DuckDuckBot|baiduspider|yandex|sogou|bitlybot|tumblr|vkShare|quora link preview|redditbot|ia_archiver|Bingbot|BingPreview|applebot|facebookexternalhit|facebookcatalog|Facebot|Messenger|meta-external|Twitterbot|LinkedInBot|Slackbot|Discordbot|WhatsApp|TelegramBot|SkypeUriPreview|Viber|Pinterestbot|Yeti|googleweblight|GPTBot|ChatGPT-User|ClaudeBot|PerplexityBot|Bytespider|CCBot|Amazonbot|Google-Extended/i;

const path = require('path');
const webpack = require('webpack');

/** @type {import('next').NextConfig} */
const nextConfig = {
  htmlLimitedBots: HTML_LIMITED_BOTS,
  reactStrictMode: true,
  // Do not advertise the framework (audit: X-Powered-By leak)
  poweredByHeader: false,
  webpack: (config) => {
    config.plugins.push(
      new webpack.ProvidePlugin({
        L: 'leaflet',
      })
    );
    return config;
  },
  allowedDevOrigins: [
    '10.0.2.15',
    '*.trycloudflare.com',
    '*.loca.lt',
  ],
  transpilePackages: ['@photo-sphere-viewer/core'],
  // Keep tracing inside frontend so the repo-root lockfile cannot nest server.js.
  outputFileTracingRoot: path.join(__dirname),
  // Render-ზე standalone + საკუთარი Node სერვერი.
  // Vercel-ზე Vercel თავად ჰოსტავს Next.js-ს — standalone იქ არ გვინდა.
  ...(process.env.VERCEL ? {} : { output: 'standalone' }),
  // Self-hosted (512 MB instance): keep ISR / fetch cache on disk only — the default
  // 50 MB in-memory LRU sits on top of the heap and never shrinks.
  ...(process.env.VERCEL ? {} : { cacheMaxMemorySize: 0 }),
  // სურათების დომენი
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '*.vrgeorgia.ge',
      },
      {
        protocol: 'https',
        hostname: 'vhome.ge',
      },
      {
        protocol: 'https',
        hostname: '*.vhome.ge',
      },
      {
        protocol: 'http',
        hostname: 'localhost',
      },
      {
        protocol: 'http',
        hostname: '192.168.1.206',
      },
      {
        protocol: 'https',
        hostname: 'vrgeorgia-api.onrender.com',
      },
      {
        protocol: 'https',
        hostname: 'api.vhome.ge',
      },
      {
        protocol: 'https',
        hostname: 'media.vhome.ge',
      },
    ],
  },
  async rewrites() {
    const language = [
      { source: '/en', destination: '/' },
      { source: '/en/:path*', destination: '/:path*' },
      { source: '/ru', destination: '/' },
      { source: '/ru/:path*', destination: '/:path*' },
    ];
    if (process.env.NODE_ENV === 'production') return language;
    const api = 'http://127.0.0.1:5000';
    return [
      ...language,
      { source: '/api/:path*', destination: `${api}/api/:path*` },
      { source: '/uploads/:path*', destination: `${api}/uploads/:path*` },
      { source: '/v/:path*', destination: `${api}/v/:path*` },
    ];
  },
  // Canonical host: https://vhome.ge (apex). www + legacy domain → apex.
  async redirects() {
    return [
      {
        source: '/:path*',
        has: [{ type: 'host', value: 'www.vhome.ge' }],
        destination: 'https://vhome.ge/:path*',
        permanent: true,
      },
      {
        source: '/:path*',
        has: [{ type: 'host', value: 'vrgeorgia.ge' }],
        destination: 'https://vhome.ge/:path*',
        permanent: true,
      },
      {
        source: '/:path*',
        has: [{ type: 'host', value: 'www.vrgeorgia.ge' }],
        destination: 'https://vhome.ge/:path*',
        permanent: true,
      },
      {
        source: '/agent/:id',
        destination: '/agents/:id',
        permanent: true,
      },
    ];
  },
  // Security headers (Content-Security-Policy is set per-request in middleware.ts with a nonce)
  async headers() {
    const isProd = process.env.NODE_ENV === 'production';
    const common = [
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'X-DNS-Prefetch-Control', value: 'on' },
      {
        key: 'Permissions-Policy',
        value:
          'camera=(), microphone=(), payment=(), usb=(), interest-cohort=(), browsing-topics=(), geolocation=(self)',
      },
      { key: 'Cross-Origin-Opener-Policy', value: 'same-origin-allow-popups' },
    ];
    if (isProd) {
      common.push({
        key: 'Strict-Transport-Security',
        value: 'max-age=63072000; includeSubDomains; preload',
      });
    }
    return [
      { source: '/(.*)', headers: common },
      {
        // Long-lived immutable cache for static icons / manifest
        source: '/(favicon.ico|favicon-16x16.png|favicon-32x32.png|apple-touch-icon.png|android-chrome-192x192.png|android-chrome-512x512.png|android-chrome-maskable-512x512.png)',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=604800, stale-while-revalidate=86400' }],
      },
      {
        source: '/.well-known/security.txt',
        headers: [{ key: 'Content-Type', value: 'text/plain; charset=utf-8' }],
      },
    ];
  },
};

module.exports = nextConfig;
