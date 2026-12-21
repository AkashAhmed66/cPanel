/** @type {import('next').NextConfig} */
export default {
  transpilePackages: ['@panel/shared'],
  async rewrites() { return [{ source: '/api/:path*', destination: `${process.env.API_URL ?? 'http://127.0.0.1:4000'}/api/:path*` }]; },
  output: 'standalone',
  // the documentation pages are Markdown files imported as text: import('./page.md?raw')
  webpack(config) { config.module.rules.push({ test: /\.md$/, resourceQuery: /raw/, type: 'asset/source' }); return config; },
};
