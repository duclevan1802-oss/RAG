// Cấu hình React cho Vite, cổng chạy giao diện và quyền đọc thư mục dùng chung.

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    fs: { allow: ['..'] },
  },
});
