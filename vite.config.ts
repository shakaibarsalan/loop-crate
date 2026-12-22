import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/** Runs the Worker in Cloudflare's own runtime next to the web app, with local R2 and queues. */
export default defineConfig({
  plugins: [react(), cloudflare()],
  server: { port: 8787, strictPort: true },
});
