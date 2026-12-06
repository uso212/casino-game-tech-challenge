import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import { chromium } from "@playwright/test";

const PORT = Number(process.env.COLD_LOAD_PORT ?? 4174);
const BASE_URL = `http://localhost:${PORT}`;
const DIST_DIR = path.resolve("dist");
const BASELINE_PATH = path.resolve("tests/fixtures/baseline.json");
const RUN_COUNT = 5;

const THROTTLE = {
  downloadMbps: 1.6,
  uploadMbps: 0.75,
  latencyMs: 150,
  cpuRate: 4,
};

const VIEWPORT = { width: 390, height: 844 };

function getCommitSha() {
  try {
    return execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

function gzipSizeForPath(urlPathname) {
  const rel = urlPathname === "/" ? "index.html" : urlPathname.replace(/^\/+/, "");
  const filePath = path.join(DIST_DIR, rel);
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return null;
  }
  const raw = fs.readFileSync(filePath);
  return zlib.gzipSync(raw, { level: 9 }).length;
}

async function waitForServer(url, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // Server not ready yet.
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for preview server at ${url}`);
}

function startPreviewServer() {
  const viteBin = path.resolve("node_modules/vite/bin/vite.js");
  const child = spawn(
    process.execPath,
    [viteBin, "preview", "--port", String(PORT), "--strictPort"],
    { stdio: "ignore" },
  );
  return child;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Math.round((sorted[mid - 1] + sorted[mid]) / 2)
    : sorted[mid];
}

async function runSingleColdLoad(browser, runIndex) {
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);

  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: THROTTLE.latencyMs,
    downloadThroughput: Math.round((THROTTLE.downloadMbps * 1_000_000) / 8),
    uploadThroughput: Math.round((THROTTLE.uploadMbps * 1_000_000) / 8),
  });
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: THROTTLE.cpuRate });

  const inflight = new Map();
  const requests = [];

  cdp.on("Network.requestWillBeSent", (params) => {
    inflight.set(params.requestId, {
      url: params.request.url,
      type: params.type ?? "Other",
      transferBytes: 0,
    });
  });

  cdp.on("Network.responseReceived", (params) => {
    const rec = inflight.get(params.requestId);
    if (rec) {
      rec.status = params.response.status;
      rec.type = params.type ?? rec.type;
    }
  });

  cdp.on("Network.loadingFinished", (params) => {
    const rec = inflight.get(params.requestId);
    if (!rec) return;
    let pathname = rec.url;
    try {
      pathname = new URL(rec.url).pathname;
    } catch {
      // Keep raw URL if not parseable.
    }
    if (pathname.endsWith("/favicon.ico")) return;
    const gzBytes = gzipSizeForPath(pathname);
    requests.push({
      path: pathname,
      type: rec.type,
      status: rec.status ?? 200,
      transferBytes: Math.round(params.encodedDataLength),
      gzBytes: gzBytes ?? Math.round(params.encodedDataLength),
    });
  });

  const startMs = performance.now();
  await page.goto(BASE_URL, { waitUntil: "domcontentloaded" });
  const canvas = page.locator("canvas");
  await canvas.waitFor({ state: "visible", timeout: 30_000 });
  const box = await canvas.boundingBox();
  if (!box || box.width <= 0 || box.height <= 0) {
    throw new Error(`Canvas not visible with non-zero size on run ${runIndex}`);
  }
  const timeToFirstVisibleCanvasMs = Math.round(performance.now() - startMs);

  // Allow any trailing critical subresources to finish reporting.
  await page.waitForLoadState("networkidle");
  await context.close();

  const totalTransferBytes = requests.reduce(
    (sum, r) => sum + r.transferBytes,
    0,
  );
  const criticalGzBytes = requests.reduce((sum, r) => sum + r.gzBytes, 0);
  const criticalTransferKiBGz = Number((criticalGzBytes / 1024).toFixed(2));

  return {
    run: runIndex,
    timeToFirstVisibleCanvasMs,
    criticalTransferKiBGz,
    totalTransferBytes,
    requests,
  };
}

async function main() {
  if (!fs.existsSync(DIST_DIR)) {
    throw new Error("Missing dist/ directory; run npm run build first.");
  }

  const server = startPreviewServer();
  let browser;
  try {
    await waitForServer(BASE_URL);
    browser = await chromium.launch({ channel: "msedge", headless: true });
    const browserVersion = browser.version();
    const runs = [];

    for (let i = 1; i <= RUN_COUNT; i++) {
      const result = await runSingleColdLoad(browser, i);
      runs.push(result);
    }

    const times = runs.map((r) => r.timeToFirstVisibleCanvasMs);
    const existing = fs.existsSync(BASELINE_PATH)
      ? JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8"))
      : {};

    const updated = {
      ...existing,
      coldLoad: {
        measuredAt: new Date().toISOString(),
        commitSha: getCommitSha(),
        browser: "msedge",
        browserVersion,
        viewport: VIEWPORT,
        throttle: THROTTLE,
        summary: {
          runs: RUN_COUNT,
          medianTimeToFirstVisibleCanvasMs: median(times),
          minTimeToFirstVisibleCanvasMs: Math.min(...times),
          maxTimeToFirstVisibleCanvasMs: Math.max(...times),
          criticalTransferKiBGz: runs[0].criticalTransferKiBGz,
        },
        runs,
      },
    };

    fs.mkdirSync(path.dirname(BASELINE_PATH), { recursive: true });
    fs.writeFileSync(BASELINE_PATH, JSON.stringify(updated, null, 2) + "\n");
    console.log(
      `Wrote ${BASELINE_PATH} (median TTFVC: ${updated.coldLoad.summary.medianTimeToFirstVisibleCanvasMs} ms, critical: ${updated.coldLoad.summary.criticalTransferKiBGz} KiB gz)`,
    );
  } finally {
    if (browser) {
      await browser.close();
    }
    server.kill();
  }
}

main().catch((err) => {
  console.error("Cold-load trace failed:", err);
  process.exit(1);
});
