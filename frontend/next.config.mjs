/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  experimental: {
    proxyTimeout: 300000
  },
  async rewrites() {
    const backendUrl = process.env.NEXT_PUBLIC_BACKEND_URL || 'http://localhost:3456';
    return [
      {
        source: '/api/:path*',
        destination: `${backendUrl}/api/:path*`
      },
      {
        source: '/v1/:path*',
        destination: `${backendUrl}/v1/:path*`
      },
      {
        source: '/v1beta/:path*',
        destination: `${backendUrl}/v1beta/:path*`
      },
      {
        source: '/outputs/:path*',
        destination: `${backendUrl}/outputs/:path*`
      }
    ];
  }
};

export default nextConfig;

