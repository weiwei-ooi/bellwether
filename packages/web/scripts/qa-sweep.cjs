// QA sweep (local checks only, not part of the build): every page x {375x812, 1440x900} x {light, dark}.
// Full-page screenshots, console errors, failed requests, horizontal scroll, axe-core (WCAG 2.1 AA + best practice).
// Usage: node scripts/qa-sweep.cjs <baseUrl> [filterRegex] [--no-axe]
// Needs Playwright and axe-core, which are not dependencies of this package: point at them with
// PLAYWRIGHT_MODULE (default "playwright"), AXE_JS (path to axe.min.js) and CHROME_PATH (optional). Behind a proxy,
// HTTPS_PROXY is passed to Chromium (local addresses bypass it). Output: QA_OUT (default ./qa-out).
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const fs = require("fs");
const path = require("path");
const AXE = process.env.AXE_JS ? fs.readFileSync(process.env.AXE_JS, "utf8") : null;

const BASE = (process.argv[2] || "http://127.0.0.1:3150").replace(/\/+$/, "");
const FILTER = process.argv[3] && !process.argv[3].startsWith("--") ? new RegExp(process.argv[3]) : null;
const NO_AXE = process.argv.includes("--no-axe") || !AXE;
const OUT = process.env.QA_OUT || "qa-out";
fs.mkdirSync(OUT, { recursive: true });

const A = "0x634601BBB43f0348594e5c1c56b8F9CB1B5AE179";
const B = "0x505Dd72a254C5bD2d3375c558284b77B609b4734";
const S = "0x9D3E6724D53e875c08B9383958B5F6F05E97b7f9";
const BUYER = "0xfb4a0d5ed3b9b218644d7316e572294336cc9d95";
// The fast-forward demo vault (not Kleros), from packages/ffwd/deployments/arbitrumSepolia.json.
const FF = "0xe7E47d5B726e790918D22D41C877D7E31cAc810d";
const PAGES = [
  ["home", "/"],
  ["epoch-smoke0", `/vault/${S}/epoch/0/`],
  ["epoch-A0", `/vault/${A}/epoch/0/`],
  ["epoch-B0", `/vault/${B}/epoch/0/`],
  ["epoch-A1", `/vault/${A}/epoch/1/`],
  ["epoch-ffwd0", `/vault/${FF}/epoch/0/`],
  ["seller-sage", "/seller/sage.bellwether.eth/"],
  ["seller-atlas", "/seller/atlas.bellwether.eth/"],
  ["seller-watchdog", "/seller/watchdog.bellwether.eth/"],
  ["seller-watchdog-q", "/seller/?name=watchdog.bellwether.eth"],
  ["me", `/me/?address=${BUYER}`],
  ["mechanism", "/mechanism/"],
];
const VIEWPORTS = [
  [375, 812],
  [1440, 900],
];
const THEMES = ["light", "dark"];

async function settle(page) {
  // Wait until no skeleton / loading status remains (live chain reads), then a short pause for the wave.
  try {
    await page.waitForFunction(
      () => !document.querySelector(".skeleton") && ![...document.querySelectorAll('[role="status"]')].some((e) => /reading|loading/i.test(e.textContent || e.getAttribute("aria-label") || "")),
      null,
      { timeout: 90_000, polling: 500 },
    );
  } catch {
    console.log("  !! still loading after 90s");
  }
  await page.waitForTimeout(3500);
}

(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || undefined,
    proxy: process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: "127.0.0.1,localhost" } : undefined,
  });
  const report = [];
  for (const [w, h] of VIEWPORTS)
    for (const theme of THEMES) {
      const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: theme, deviceScaleFactor: 1 });
      for (const [name, p] of PAGES) {
        if (FILTER && !FILTER.test(`${name}-${w}-${theme}`)) continue;
        const page = await ctx.newPage();
        const errors = [];
        const failed = [];
        page.on("console", (m) => {
          if (m.type() === "error" || m.type() === "warning") errors.push(`${m.type()}: ${m.text().slice(0, 300)}`);
        });
        page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
        page.on("requestfailed", (r) => failed.push(`${r.failure()?.errorText} ${r.url().slice(0, 120)}`));
        page.on("response", (r) => {
          if (r.status() >= 400) failed.push(`${r.status()} ${r.url().slice(0, 120)}`);
        });
        const t0 = Date.now();
        await page.goto(BASE + p, { waitUntil: "load" });
        await settle(page);
        const dt = Date.now() - t0;
        const hs = await page.evaluate(() => ({ sw: document.scrollingElement.scrollWidth, iw: innerWidth, bw: document.body.scrollWidth }));
        // elements wider than the viewport (even if body hides overflow)
        const wide = await page.evaluate(() => {
          const out = [];
          for (const el of document.querySelectorAll("body *")) {
            const r = el.getBoundingClientRect();
            if (r.width > 0 && (r.right > innerWidth + 1 || r.left < -1)) {
              let p = el.parentElement, clipped = false;
              while (p && p !== document.body) {
                const cs = getComputedStyle(p);
                if (/(auto|scroll|hidden|clip)/.test(cs.overflowX)) { clipped = true; break; }
                p = p.parentElement;
              }
              if (!clipped && !el.classList.contains("sr-only")) out.push(`${el.tagName.toLowerCase()}.${(el.className?.baseVal ?? el.className ?? "").toString().slice(0, 60)} r=${Math.round(r.right)}`);
            }
          }
          return out.slice(0, 8);
        });
        const file = path.join(OUT, `${name}-${w}-${theme}.png`);
        await page.screenshot({ path: file, fullPage: true });
        let axe = null;
        if (!NO_AXE) {
          await page.addScriptTag({ content: AXE });
          axe = await page.evaluate(async () => {
            const r = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] } });
            return r.violations.map((v) => ({ id: v.id, impact: v.impact, n: v.nodes.length, sample: v.nodes.slice(0, 2).map((x) => x.target.join(" ") + " :: " + (x.failureSummary || "").slice(0, 160)) }));
          });
        }
        const text = await page.evaluate(() => document.body.innerText);
        fs.writeFileSync(file.replace(/\.png$/, ".txt"), text);
        const rec = { name, w, theme, ms: dt, hscroll: hs.sw > hs.iw, sw: hs.sw, wide, errors, failed, axe };
        report.push(rec);
        console.log(`${name}-${w}-${theme} ${dt}ms hscroll=${rec.hscroll}(${hs.sw}/${hs.iw}) errs=${errors.length} failed=${failed.length} axe=${axe ? axe.length : "-"}`);
        for (const e of errors) console.log("   E " + e);
        for (const f of failed) console.log("   F " + f);
        for (const x of wide) console.log("   W " + x);
        if (axe) for (const v of axe) console.log(`   A ${v.impact} ${v.id} x${v.n} ${v.sample.join(" | ")}`);
        await page.close();
      }
      await ctx.close();
    }
  fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(report, null, 2));
  await browser.close();
})();
