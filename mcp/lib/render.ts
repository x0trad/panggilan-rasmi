// Headless renderer for the Alat Dalaman tools (Panggilan Rasmi + Takziah).
// Loads the ORIGINAL HTML tools from ./web in Chromium, fills in the inputs and
// exports the canvas as PNG — rendering is not re-implemented, so output matches
// the web tool. One line is injected to expose internal state on `window`.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, extname } from "node:path";
import { randomUUID } from "node:crypto";
import puppeteer, { type Browser, type Page } from "puppeteer-core";

// The HTML tools are loaded from the live site by default, so web updates flow through
// automatically. Set WEB_DIR to a local folder (with index.html etc.) to serve offline.
const WEB_BASE_URL = (process.env.WEB_BASE_URL || "https://panggilan-rasmi.vercel.app").replace(/\/+$/, "");
const WEB_DIR = process.env.WEB_DIR ? resolve(process.env.WEB_DIR) : null;
const ORIGIN = WEB_DIR ? "http://alat-dalaman.local" : WEB_BASE_URL;

export const COUNTRIES: Record<string, string> = {
  MY: "Malaysia", US: "United States", PK: "Pakistan", EG: "Egypt", SA: "Saudi Arabia",
  QA: "Qatar", AE: "UAE", TR: "Türkiye", ID: "Indonesia", SG: "Singapore", CN: "China",
  JP: "Japan", KR: "South Korea", GB: "United Kingdom", FR: "France", DE: "Germany",
  JO: "Jordan", PS: "Palestine", OTHER: "Other / custom",
};
const COUNTRY_INDEX = Object.fromEntries(Object.keys(COUNTRIES).map((c, i) => [c, i]));

const ANCHOR = "\n  renderFinal();\n  if(document.fonts && document.fonts.ready){";
const HOOKS: Record<string, string> = {
  "index.html":
    "\n  window.__pr = { state: state, renderFinal: renderFinal, setZoom: setZoom, clampCrop: clampCrop," +
    " redrawCropBitmap: redrawCropBitmap, baseScaleFor: baseScaleFor, CUTOUT_W: CUTOUT_W, CUTOUT_H: CUTOUT_H," +
    " iconReady: function(){ return callIconReady; } };",
  "takziah.html":
    "\n  window.__tz = { state: state, renderFinal: renderFinal, bgReady: function(k){ return BG_READY[k]; } };",
};
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
};

const EMOJI_FONT_URL =
  "https://cdn.jsdelivr.net/gh/googlefonts/noto-emoji@main/fonts/NotoColorEmoji.ttf";

let browserPromise: Promise<Browser> | null = null;

async function ensureEmojiFont(): Promise<void> {
  // Serverless Chromium ships without an emoji font; the card watermark uses a flag emoji.
  const dir = process.env.FONTCONFIG_PATH || join(tmpdir(), "fonts");
  const dest = join(dir, "NotoColorEmoji.ttf");
  if (existsSync(dest)) return;
  try {
    const r = await fetch(EMOJI_FONT_URL, { signal: AbortSignal.timeout(6000) });
    if (!r.ok) return;
    mkdirSync(dir, { recursive: true });
    writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
  } catch {
    /* best effort — watermark falls back to a plain glyph */
  }
}

async function getBrowser(): Promise<Browser> {
  if (browserPromise) {
    const b = await browserPromise.catch(() => null);
    if (b && b.connected) return b;
  }
  browserPromise = (async () => {
    if (process.env.CHROME_PATH) {
      return puppeteer.launch({ executablePath: process.env.CHROME_PATH, headless: true, args: ["--no-sandbox"] });
    }
    const chromium = (await import("@sparticuz/chromium")).default;
    const executablePath = await chromium.executablePath(); // also sets up /tmp/fonts
    await ensureEmojiFont();
    return puppeteer.launch({ executablePath, headless: true, args: chromium.args });
  })();
  return browserPromise;
}

async function openTool(file: "index.html" | "takziah.html"): Promise<Page> {
  const browser = await getBrowser();
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 1000, deviceScaleFactor: 1 });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  (page as any).__errors = errors;

  await page.setRequestInterception(true);
  page.on("request", async (req) => {
    const url = req.url();
    if (!url.startsWith(ORIGIN + "/")) return void req.continue(); // Google Fonts etc.
    const rel = url.slice(ORIGIN.length).split("?")[0].replace(/^\/+/, "") || "index.html";
    try {
      let body: Buffer;
      if (WEB_DIR) {
        const path = resolve(WEB_DIR, rel);
        if (!path.startsWith(WEB_DIR + "/") || !existsSync(path)) {
          return void req.respond({ status: 404, body: "not found" });
        }
        body = readFileSync(path);
      } else if (HOOKS[rel]) {
        const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
        if (!r.ok) return void req.respond({ status: r.status, body: `upstream ${r.status}` });
        body = Buffer.from(await r.arrayBuffer());
      } else {
        return void req.continue(); // images etc. straight from the live site
      }
      if (HOOKS[rel]) {
        const text = body.toString("utf-8");
        if (!text.includes(ANCHOR)) {
          (page as any).__errors.push(`${rel}: hook anchor not found — the HTML tool changed, update lib/render.ts`);
          return void req.respond({ status: 500, body: "hook anchor not found" });
        }
        body = Buffer.from(text.replace(ANCHOR, HOOKS[rel] + ANCHOR), "utf-8");
      }
      req.respond({ status: 200, body, contentType: MIME[extname(rel).toLowerCase()] ?? "application/octet-stream" });
    } catch (e) {
      (page as any).__errors.push(`load ${rel}: ${e}`);
      req.respond({ status: 502, body: "fetch failed" });
    }
  });

  await page.goto(`${ORIGIN}/${file}`, { waitUntil: "load" });
  await page
    .evaluate(() => Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 8000))]))
    .catch(() => {});
  return page;
}

async function exportCanvas(page: Page): Promise<Buffer> {
  const errors: string[] = (page as any).__errors;
  if (errors.length) throw new Error("Page error while rendering: " + errors.join("; "));
  const dataUrl: string = await page.evaluate(() =>
    (document.getElementById("finalCanvas") as HTMLCanvasElement).toDataURL("image/png"),
  );
  return Buffer.from(dataUrl.split(",", 2)[1], "base64");
}

async function setRange(page: Page, selector: string, value: number) {
  await page.$eval(
    selector,
    (el, v) => {
      (el as HTMLInputElement).value = String(v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    },
    value,
  );
}

async function setText(page: Page, selector: string, value: string) {
  await page.$eval(
    selector,
    (el, v) => {
      (el as HTMLInputElement).value = v;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    },
    value,
  );
}

async function upload(page: Page, selector: string, file: string) {
  const input = await page.$(selector);
  if (!input) throw new Error(`missing ${selector}`);
  await (input as any).uploadFile(file);
}

/** Fetch an http(s) URL or decode a data: URI into a temp file. */
export async function fetchImage(src: string): Promise<string> {
  let buf: Buffer;
  if (src.startsWith("data:")) {
    buf = Buffer.from(src.slice(src.indexOf(",") + 1), "base64");
  } else if (/^https?:\/\//i.test(src)) {
    const r = await fetch(src, {
      headers: { "user-agent": "Mozilla/5.0 alat-dalaman-mcp" },
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) throw new Error(`Could not download image (${r.status}): ${src}`);
    buf = Buffer.from(await r.arrayBuffer());
  } else {
    throw new Error(`Image must be an http(s) URL or a data: URI (got "${src.slice(0, 60)}")`);
  }
  if (buf.length > 15 * 1024 * 1024) throw new Error("Image too large (max 15 MB)");
  const ext = buf[0] === 0x89 ? ".png" : buf[0] === 0xff ? ".jpg" : buf.subarray(8, 12).toString() === "WEBP" ? ".webp" : ".img";
  const out = join(tmpdir(), `ad-${randomUUID()}${ext}`);
  writeFileSync(out, buf);
  return out;
}

export interface PanggilanArgs {
  scene: string; caller: string; name: string; title: string; country: string; flag?: string;
  ratio: string; corner: string; insetSize: number; showBorder: boolean; callerZoom: number;
  callerPanX: number; callerPanY: number; flagZoom: number; flagPosition: number;
  gradientReach: number; gradientOpacity: number;
}

export async function renderPanggilan(a: PanggilanArgs): Promise<Buffer> {
  const page = await openTool("index.html");
  try {
    if (a.ratio !== "3:2") await page.click(`#ratioSelect button[data-ratio="${a.ratio}"]`);
    if (a.corner !== "tl") await page.click(`#cornerPick button[data-corner="${a.corner}"]`);
    await upload(page, "#sceneInput", a.scene);
    await page.waitForFunction(() => !!(window as any).__pr.state.sceneImg, { timeout: 20000 });
    await upload(page, "#cutoutInput", a.caller);
    await page.waitForFunction(() => !!(window as any).__pr.state.cutoutImg, { timeout: 20000 });
    await page.select("#countrySelect", String(COUNTRY_INDEX[a.country]));
    await setText(page, "#nameInput", a.name);
    await setText(page, "#titleInput", a.title);
    if (!a.showBorder) await page.click("#borderToggle");
    await setRange(page, "#scaleSlider", a.insetSize);
    if (a.flag) {
      await upload(page, "#flagInput", a.flag);
      await page.waitForFunction(() => !!(window as any).__pr.state.flagImg, { timeout: 20000 });
      await setRange(page, "#flagZoomSlider", a.flagZoom);
      await setRange(page, "#flagPosSlider", a.flagPosition);
      await setRange(page, "#gradientReachSlider", a.gradientReach);
      await setRange(page, "#gradientOpacitySlider", a.gradientOpacity);
    }
    await page.evaluate(
      (zoom, px, py) => {
        const p = (window as any).__pr, s = p.state;
        p.setZoom(zoom);
        const sc = p.baseScaleFor(s.fullW, s.fullH) * s.cropZoom;
        const iw = s.fullW * sc, ih = s.fullH * sc;
        s.cropX = ((p.CUTOUT_W - iw) / 2) * (1 + px);
        s.cropY = ((p.CUTOUT_H - ih) / 2) * (1 + py);
        p.clampCrop();
        p.redrawCropBitmap();
      },
      a.callerZoom, a.callerPanX, a.callerPanY,
    );
    await page.waitForFunction(() => (window as any).__pr.iconReady(), { timeout: 5000 });
    await page.evaluate(() => (window as any).__pr.renderFinal());
    return await exportCanvas(page);
  } finally {
    await page.close();
  }
}

export interface TakziahArgs {
  template: "muslim" | "nonmuslim"; name: string; title: string; dateGregorian: string;
  dateHijri: string; date: string; photo?: string; photoZoom: number; photoPanX: number;
  photoPanY: number; photoSize: number; photoContrast: number;
}

export async function renderTakziah(a: TakziahArgs): Promise<Buffer> {
  const page = await openTool("takziah.html");
  try {
    if (a.template !== "muslim") await page.click(`#templateToggle button[data-tpl="${a.template}"]`);
    await page.waitForFunction((t) => (window as any).__tz.bgReady(t), { timeout: 20000 }, a.template);
    await setText(page, "#nameInput", a.name);
    await setText(page, "#titleInput", a.title);
    if (a.template === "muslim") {
      await setText(page, "#dateGregInput", a.dateGregorian);
      await setText(page, "#dateHijriInput", a.dateHijri);
    } else {
      await setText(page, "#dateSimpleInput", a.date);
    }
    if (a.photo) {
      await upload(page, "#photoInput", a.photo);
      await page.waitForFunction(() => !!(window as any).__tz.state.photoCanvas, { timeout: 20000 });
      await setRange(page, "#photoZoomSlider", a.photoZoom);
      await setRange(page, "#photoPanXSlider", a.photoPanX);
      await setRange(page, "#photoPanYSlider", a.photoPanY);
      await setRange(page, "#photoSizeSlider", a.photoSize);
      await setRange(page, "#photoContrastSlider", a.photoContrast);
    }
    await page.evaluate(() => (window as any).__tz.renderFinal());
    return await exportCanvas(page);
  } finally {
    await page.close();
  }
}
