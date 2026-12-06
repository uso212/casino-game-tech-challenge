import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import { chromium } from "@playwright/test";

const PORT = Number(process.env.COLD_LOAD_PORT ?? 4174);
const BASE_URL = `http://localhost:${PORT}`;
const DIST_DIR = path.resolve("dist");
const PROBE_PATH = path.resolve("tests/fixtures/mock-probe.json");

const THROTTLE = {
  downloadMbps: 1.6,
  uploadMbps: 0.75,
  latencyMs: 150,
  cpuRate: 4,
};

const VIEWPORT = { width: 390, height: 844 };

function parseArgs(argv) {
  let runs = 5;
  let throttle = true;
  let outPath = path.resolve("tests/fixtures/baseline.json");
  let label = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--runs" && argv[i + 1]) {
      runs = Math.max(1, Number(argv[++i]));
    } else if (arg === "--throttle") {
      throttle = true;
    } else if (arg === "--no-throttle") {
      throttle = false;
    } else if (arg === "--out" && argv[i + 1]) {
      outPath = path.resolve(argv[++i]);
    } else if (arg === "--label" && argv[i + 1]) {
      label = argv[++i];
    }
  }
  return { runs, throttle, outPath, label };
}

function getCommitSha() {
  try {
    return execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

function walkFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function summarizeDist() {
  const files = walkFiles(DIST_DIR);
  let jsFileCount = 0;
  let totalRawBytes = 0;
  let totalGzBytes = 0;
  let entryGzBytes = 0;

  for (const file of files) {
    const raw = fs.readFileSync(file);
    const gz = zlib.gzipSync(raw, { level: 9 }).length;
    totalRawBytes += raw.length;
    totalGzBytes += gz;
    if (file.endsWith(".js")) {
      jsFileCount++;
      if (path.basename(file).startsWith("index-")) {
        entryGzBytes = gz;
      }
    }
  }

  return {
    fileCount: files.length,
    jsFileCount,
    totalRawKiB: Number((totalRawBytes / 1024).toFixed(2)),
    totalGzKiB: Number((totalGzBytes / 1024).toFixed(2)),
    entryGzKiB: Number((entryGzBytes / 1024).toFixed(2)),
  };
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
  return spawn(
    process.execPath,
    [viteBin, "preview", "--port", String(PORT), "--strictPort"],
    { stdio: "ignore" },
  );
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Math.round((sorted[mid - 1] + sorted[mid]) / 2)
    : sorted[mid];
}

async function runSingleColdLoad(browser, runIndex, throttle, probe) {
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);

  await cdp.send("Network.enable");
  await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
  if (throttle) {
    await cdp.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: THROTTLE.latencyMs,
      downloadThroughput: Math.round((THROTTLE.downloadMbps * 1_000_000) / 8),
      uploadThroughput: Math.round((THROTTLE.uploadMbps * 1_000_000) / 8),
    });
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: THROTTLE.cpuRate });
  }

  const inflight = new Map();
  const requests = [];
  let wsConnectedAtMs = null;
  let wsWelcomeAtMs = null;
  let wsFirstQuoteAtMs = null;
  const startMs = performance.now();

  await page.routeWebSocket("**/games/coinflip*", (socket) => {
    wsConnectedAtMs = Math.round(performance.now() - startMs);
    const { welcome, balance, open_round, pong, quote, round, acked } =
      probe.messages;
    const replies = {
      hello: welcome,
      get_balance: balance,
      get_open_round: open_round,
      ping: pong,
      get_quote: {
        ...quote,
        expiresAt: new Date(Date.now() + 30_000).toISOString(),
      },
      place_round: round,
      ack_round: acked,
    };
    socket.onMessage((payload) => {
      const request = JSON.parse(String(payload));
      const reply =
        request.type === "get_quote"
          ? { ...replies.get_quote, reqId: request.reqId, bet: request.bet }
          : { ...replies[request.type], reqId: request.reqId };
      if (request.type === "hello" && wsWelcomeAtMs === null) {
        wsWelcomeAtMs = Math.round(performance.now() - startMs);
      }
      if (request.type === "get_quote" && wsFirstQuoteAtMs === null) {
        wsFirstQuoteAtMs = Math.round(performance.now() - startMs);
      }
      socket.send(JSON.stringify(reply));
    });
  });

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

  await page.goto(BASE_URL, { waitUntil: "domcontentloaded" });
  const canvas = page.locator("canvas");
  await canvas.waitFor({ state: "visible", timeout: 30_000 });
  const box = await canvas.boundingBox();
  if (!box || box.width <= 0 || box.height <= 0) {
    throw new Error(`Canvas not visible with non-zero size on run ${runIndex}`);
  }
  const timeToFirstVisibleCanvasMs = Math.round(performance.now() - startMs);

  const flipButton = page.locator("#flip");
  await flipButton.waitFor({ state: "visible", timeout: 30_000 });
  await page.waitForFunction(
    () => {
      const btn = document.getElementById("flip");
      return btn instanceof HTMLButtonElement && !btn.disabled;
    },
    null,
    { timeout: 30_000 },
  );
  const timeToPlayableMs = Math.round(performance.now() - startMs);

  const criticalGzBytes = requests.reduce((sum, r) => sum + r.gzBytes, 0);
  const criticalTransferKiBGz = Number((criticalGzBytes / 1024).toFixed(2));

  // Allow any trailing subresources to finish reporting.
  await page.waitForLoadState("networkidle");
  await context.close();

  const totalTransferBytes = requests.reduce(
    (sum, r) => sum + r.transferBytes,
    0,
  );
  const totalGzBytes = requests.reduce((sum, r) => sum + r.gzBytes, 0);
  const totalTransferKiBGz = Number((totalGzBytes / 1024).toFixed(2));

  return {
    run: runIndex,
    timeToFirstVisibleCanvasMs,
    timeToPlayableMs,
    wsTimingMs: {
      connected: wsConnectedAtMs,
      welcome: wsWelcomeAtMs,
      firstQuote: wsFirstQuoteAtMs,
    },
    criticalTransferKiBGz,
    totalTransferKiBGz,
    totalTransferBytes,
    requests,
  };
}

async function main() {
  if (!fs.existsSync(DIST_DIR)) {
    throw new Error("Missing dist/ directory; run npm run build first.");
  }
  const args = parseArgs(process.argv.slice(2));
  const probe = JSON.parse(fs.readFileSync(PROBE_PATH, "utf8"));
  const distSummary = summarizeDist();

  const server = startPreviewServer();
  let browser;
  try {
    await waitForServer(BASE_URL);
    browser = await chromium.launch({ channel: "msedge", headless: true });
    const browserVersion = browser.version();
    const runs = [];

    for (let i = 1; i <= args.runs; i++) {
      const result = await runSingleColdLoad(browser, i, args.throttle, probe);
      runs.push(result);
    }

    const canvasTimes = runs.map((r) => r.timeToFirstVisibleCanvasMs);
    const playableTimes = runs.map((r) => r.timeToPlayableMs);
    const wsQuoteTimes = runs
      .map((r) => r.wsTimingMs.firstQuote)
      .filter((v) => typeof v === "number");

    const measurement = {
      measuredAt: new Date().toISOString(),
      commitSha: getCommitSha(),
      browser: "msedge",
      browserVersion,
      viewport: VIEWPORT,
      throttle: args.throttle ? THROTTLE : null,
      dist: distSummary,
      summary: {
        runs: args.runs,
        medianTimeToFirstVisibleCanvasMs: median(canvasTimes),
        minTimeToFirstVisibleCanvasMs: Math.min(...canvasTimes),
        maxTimeToFirstVisibleCanvasMs: Math.max(...canvasTimes),
        medianTimeToPlayableMs: median(playableTimes),
        minTimeToPlayableMs: Math.min(...playableTimes),
        maxTimeToPlayableMs: Math.max(...playableTimes),
        medianWsFirstQuoteMs: wsQuoteTimes.length > 0 ? median(wsQuoteTimes) : null,
        criticalTransferKiBGz: runs[0].criticalTransferKiBGz,
        totalTransferKiBGz: runs[0].totalTransferKiBGz,
      },
      runs,
    };

    const existing = fs.existsSync(args.outPath)
      ? JSON.parse(fs.readFileSync(args.outPath, "utf8"))
      : {};

    const updated = args.label
      ? { ...existing, [args.label]: measurement }
      : { ...existing, coldLoad: measurement };

    fs.mkdirSync(path.dirname(args.outPath), { recursive: true });
    fs.writeFileSync(args.outPath, JSON.stringify(updated, null, 2) + "\n");
    console.log(
      `Wrote ${args.outPath} [${args.label ?? "coldLoad"}] (median TTFVC: ${measurement.summary.medianTimeToFirstVisibleCanvasMs} ms, playable: ${measurement.summary.medianTimeToPlayableMs} ms, critical: ${measurement.summary.criticalTransferKiBGz} KiB gz, total: ${measurement.summary.totalTransferKiBGz} KiB gz)`,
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
