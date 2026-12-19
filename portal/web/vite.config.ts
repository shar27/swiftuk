import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Relative asset URLs: the server mounts the portal at "/" or at BASE_PATH (for example "/admin").
// `npm run dev` here, with the portal server running on :3000, forwards the API to it.
export default defineConfig({
  base: "./",
  plugins: [react()],
  server: { proxy: { "/api": "http://localhost:3000", "/i": "http://localhost:3000" } },
});
