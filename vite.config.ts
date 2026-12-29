import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";
import { installFiles } from "./scripts/install-files.ts";

function offline(): Plugin {
  return {
    name: "offline-shell",
    apply: "build",
    generateBundle(_, bundle) {
      const assets = [
        "/index.html",
        ...installFiles,
        // The PDF reader and the globe are large and loaded only when used, so phones don't download them with every update.
        ...Object.values(bundle).flatMap(file => file.type === "chunk" && file.isEntry
          ? [file.fileName, ...file.imports, ...file.viteMetadata!.importedCss].map(name => `/${name}`) : []),
      ];
      const source = readFileSync("src/service-worker.js", "utf8");
      const hash = createHash("sha256")
        .update(source)
        .update(readFileSync("index.html"));
      for (const file of installFiles) hash.update(readFileSync(`public${file}`));
      for (const file of assets) hash.update(file);
      const version = `bogwrangler-${hash.digest("hex").slice(0, 16)}`;
      this.emitFile({
        type: "asset",
        fileName: "sw.js",
        source: source
          .replace("__CACHE_VERSION__", JSON.stringify(version))
          .replace("__PRECACHE_ASSETS__", JSON.stringify(assets)),
      });
    },
  };
}

export default defineConfig({
  plugins: [offline()],
  // The server compares Origin with Host, so the proxy keeps the browser's Host.
  server: { proxy: Object.fromEntries(["/api", "/login", "/maps"].map((path) => [path, { target: `http://127.0.0.1:${process.env.PORT ?? 8787}`, changeOrigin: false }])) },
  build: { target: "es2022" },
});
