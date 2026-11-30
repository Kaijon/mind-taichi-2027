import { build } from "esbuild";
import { cp, mkdir, rm, readFile, writeFile } from "node:fs/promises";
await rm("dist", { recursive: true, force: true });
await mkdir("dist/multiplayer", { recursive: true });
await mkdir("dist/multiplayer/dashboard", { recursive: true });
await cp("index.html", "dist/index.html");
await cp("multiplayer/index.html", "dist/multiplayer/index.html");
await cp("multiplayer/index.html", "dist/multiplayer/dashboard/index.html");
await cp("multiplayer/style.css", "dist/multiplayer/style.css");
const fontRoot = "node_modules/@fontsource-variable/noto-sans-tc";
await cp(fontRoot + "/files", "dist/multiplayer/fonts", { recursive: true });
await cp(fontRoot + "/LICENSE", "dist/multiplayer/fonts/LICENSE");
const fontCSS = await readFile(fontRoot + "/index.css", "utf8");
await writeFile(
  "dist/multiplayer/fonts.css",
  fontCSS.replaceAll("./files/", "./fonts/"),
);
await build({
  entryPoints: ["multiplayer/app.js", "multiplayer/home-rooms.js", "multiplayer/personal-qr.js"],
  bundle: true,
  format: "esm",
  define: {
    "process.env.SUPABASE_URL": JSON.stringify(process.env.SUPABASE_URL || ""),
    "process.env.SUPABASE_PUBLISHABLE_KEY": JSON.stringify(
      process.env.SUPABASE_PUBLISHABLE_KEY || "",
    ),
  },
  outdir: "dist/multiplayer",
});
