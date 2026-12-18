/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  // El paquete compartido se publica como TypeScript fuente dentro del monorepo.
  transpilePackages: ['@gannar/shared'],
  outputFileTracingRoot: new URL('../../', import.meta.url).pathname,
  poweredByHeader: false,
};

export default nextConfig;
