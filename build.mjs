// Build the unpacked extension into dist/.
import { build } from "esbuild";
import { cpSync, mkdirSync, rmSync } from "node:fs";

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist", { recursive: true });

await build({
  entryPoints: { content: "src/content.js", popup: "src/popup.js" },
  bundle: true,
  format: "iife",
  target: "chrome120",
  minify: true,
  legalComments: "none",
  outdir: "dist",
});

// The exact tokenizer is a separate ES module, imported on demand by the content script.
await build({
  entryPoints: { tokenizer: "src/tokenizer-entry.js" },
  bundle: true,
  format: "esm",
  target: "chrome120",
  minify: true,
  legalComments: "none",
  outdir: "dist",
});

cpSync("static", "dist", { recursive: true });
console.log("built dist/");
