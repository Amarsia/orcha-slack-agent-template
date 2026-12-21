import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

const root = import.meta.dirname;

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, root, ["PORT"]);
  const apiPort = Number(process.env.PORT ?? env.PORT) || 3001;

  return {
    root: resolve(root, "web"),
    envDir: root,
    publicDir: resolve(root, "public"),
    plugins: [react()],
    resolve: { alias: { "@": root } },
    build: {
      outDir: resolve(root, "dist/web"),
      emptyOutDir: true,
    },
    server: {
      port: 3000,
      strictPort: true,
      proxy: { "/api": `http://127.0.0.1:${apiPort}` },
    },
  };
});
