import type { NextConfig } from 'next';
import { s3ForcePathStyle } from './features/keystone/lib/s3-storage';

const s3Hostname = process.env.S3_ENDPOINT ? process.env.S3_ENDPOINT.replace(/^https?:\/\//, '').replace(/:\d+$/, '') : '/';

const nextConfig: NextConfig = {
  reactCompiler: true,
  allowedDevOrigins: ['law-firm.local'],
  // graphql-upload must be one module instance: the shared Keystone context (built in whichever
  // server layer loads first) checks `instanceof Upload` against the class /api/graphql's
  // processRequest creates. A bundled second copy rejects every portrait upload.
  serverExternalPackages: ['graphql', 'graphql-upload'],
  experimental: {
    serverActions: {
      bodySizeLimit: '10mb',
    },
  },
  // Addresses people type or other sites link to by habit lead to the booking page.
  async redirects() {
    return ['/book', '/booking', '/schedule', '/appointments'].map((source) => ({ source, destination: '/consultation', permanent: false }))
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        // Virtual-hosted buckets serve images from <bucket>.<endpoint host>
        hostname: s3ForcePathStyle(process.env.S3_ENDPOINT) ? s3Hostname : `${process.env.S3_BUCKET_NAME}.${s3Hostname}`,
        port: '',
        pathname: '/**',
      },
    ],
  },
};

export default nextConfig;