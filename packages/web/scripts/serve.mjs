// Tiny static server for the export in out/ (local checks only). Usage: node scripts/serve.mjs [port]
// Honors NEXT_PUBLIC_BASE_PATH so a GitHub Pages build (/bellwether) can be checked locally too.
import { createServer } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, isAbsolute, join, normalize, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..", "out");
const PORT = Number(process.argv[2] ?? process.env.PORT ?? 3150);
const BASE = (process.env.NEXT_PUBLIC_BASE_PATH ?? "").replace(/\/+$/, "");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".txt": "text/plain", ".woff2": "font/woff2" };

createServer((req, res) => {
  let p;
  try {
    p = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
  } catch {
    return void res.writeHead(400).end("bad request");
  }
  if (BASE) {
    if (!p.startsWith(BASE)) return void res.writeHead(404).end("not under base path");
    p = p.slice(BASE.length) || "/";
  }
  let f = normalize(join(ROOT, p));
  const rel = relative(ROOT, f);
  if (rel.startsWith("..") || isAbsolute(rel)) return void res.writeHead(403).end();
  if (existsSync(f) && statSync(f).isDirectory()) f = join(f, "index.html");
  if (!existsSync(f)) {
    res.writeHead(404, { "content-type": TYPES[".html"] });
    return void createReadStream(join(ROOT, "404.html")).pipe(res);
  }
  res.writeHead(200, { "content-type": TYPES[extname(f)] ?? "application/octet-stream" });
  createReadStream(f).pipe(res);
}).listen(PORT, "127.0.0.1", () => console.log(`serving ${ROOT} at http://127.0.0.1:${PORT}${BASE}/`));
