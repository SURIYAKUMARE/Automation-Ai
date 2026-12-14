/** @type {import('next').NextConfig} */
const videoTools = [
  './node_modules/ffmpeg-static/ffmpeg',
  './node_modules/@ffprobe-installer/linux-*/ffprobe',
];

const nextConfig = {
  reactStrictMode: true,
  outputFileTracingIncludes: {
    '/api/automation/uploads': videoTools,
    '/api/media/upload': videoTools,
    '/api/media/direct-upload': videoTools,
  },
};
export default nextConfig;
