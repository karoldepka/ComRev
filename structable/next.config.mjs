const nextConfig = {
  reactStrictMode: true,
  // Container images (deploy/frontend.Dockerfile) run the self-contained server; Vercel builds as usual.
  ...(process.env.NEXT_OUTPUT_STANDALONE === '1' ? { output: 'standalone' } : {}),
};

export default nextConfig;
