/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // The county model's map tiles are read from disk at request time; ship them with the server function
  experimental: { outputFileTracingIncludes: { '/api/plan': ['./data/county/**/*'] } },
};

export default nextConfig;
