import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import WebSocket from "ws";

const BASE_URL = process.env.COINFLIP_URL ?? "ws://localhost:8080";
const MOCK_DIR =
  process.env.COINFLIP_MOCK_DIR ??
  "C:\\Users\\jonat\\Documents\\challenge-coinflip";
const FAULT_PROBE_PORT = Number(process.env.COINFLIP_FAULT_PORT ?? 8089);
const OUT_PATH = path.resolve("tests/fixtures/mock-probe.json");
const TIMEOUT_MS = 5000;

function makeWsUrl(baseUrl, pathname, params = {}) {
  const url = new URL(baseUrl);
  url.pathname = pathname;
  url.search = "";
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) {
      url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}

function connectClient(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages = [];
    const waiters = [];
    let seq = 0;

    ws.on("message", (raw) => {
      const frame = JSON.parse(raw.toString());
      messages.push(frame);
      for (let i = 0; i < waiters.length; i++) {
        if (waiters[i].pred(frame)) {
          const w = waiters.splice(i, 1)[0];
          clearTimeout(w.timer);
          w.res(frame);
          break;
        }
      }
    });

    ws.on("error", (err) => {
      reject(err instanceof Error ? err : new Error(String(err)));
    });

    ws.on("open", () => {
      resolve({
        ws,
        messages,
        send(type, body = {}) {
          const reqId = `probe-${++seq}`;
          ws.send(JSON.stringify({ reqId, type, ...body }));
          return reqId;
        },
        next(pred, label) {
          const idx = messages.findIndex(pred);
          if (idx >= 0) {
            return Promise.resolve(messages.splice(idx, 1)[0]);
          }
          return new Promise((res, rej) => {
            const timer = setTimeout(
              () => rej(new Error(`Timeout waiting for ${label}`)),
              TIMEOUT_MS,
            );
            waiters.push({ pred, res, rej, timer });
          });
        },
        waitClose() {
          return new Promise((res) => {
            if (ws.readyState === WebSocket.CLOSED) {
              res({ code: null, reason: "" });
              return;
            }
            ws.once("close", (code, reasonBuf) => {
              res({ code, reason: reasonBuf.toString() });
            });
          });
        },
      });
    });
  });
}

function shapeOf(obj) {
  if (obj === null) return "null";
  if (Array.isArray(obj)) return "array";
  if (typeof obj !== "object") return typeof obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] =
      v === null
        ? "null"
        : Array.isArray(v)
          ? "array"
          : typeof v === "object"
            ? shapeOf(v)
            : typeof v;
  }
  return out;
}

async function run() {
  const userId = `probe-${Date.now()}`;
  const recorded = {
    probedAt: new Date().toISOString(),
    endpoint: BASE_URL,
    messages: {},
    shapes: {},
    errors: {},
    closeCodes: {},
    quoteTtlMs: null,
    reconnectReplayOrder: [],
    notes: {
      quote_changed: {
        observed: false,
        covered: false,
        reason:
          "tierShift probabilityPerMinute is capped at [0, 1] per minute in mock config and cannot be deterministically forced within a bounded <5s probe wait",
        shape: {
          type: "quote_changed",
          quoteId: "string",
          bet: "number",
          multiplier: "number",
        },
      },
    },
  };

  // 1. Connect and hello -> welcome
  const c1 = await connectClient(
    makeWsUrl(BASE_URL, "/games/coinflip", { userId }),
  );
  c1.send("hello", { clientVersion: "m0-probe" });
  const welcome = await c1.next((m) => m.type === "welcome", "welcome");
  recorded.messages.welcome = welcome;
  recorded.shapes.welcome = shapeOf(welcome);

  // 2. get_balance, get_open_round, ping
  c1.send("get_balance");
  const balance = await c1.next((m) => m.type === "balance", "balance");
  recorded.messages.balance = balance;
  recorded.shapes.balance = shapeOf(balance);

  c1.send("get_open_round");
  const openRound = await c1.next((m) => m.type === "open_round", "open_round");
  recorded.messages.open_round = openRound;
  recorded.shapes.open_round = shapeOf(openRound);

  c1.send("ping");
  const pong = await c1.next((m) => m.type === "pong", "pong");
  recorded.messages.pong = pong;
  recorded.shapes.pong = shapeOf(pong);

  // 3. get_quote + TTL
  const quoteSentAt = Date.now();
  c1.send("get_quote", { bet: 10 });
  const quote = await c1.next((m) => m.type === "quote", "quote");
  recorded.messages.quote = quote;
  recorded.shapes.quote = shapeOf(quote);
  recorded.quoteTtlMs =
    Math.round((Date.parse(quote.expiresAt) - quoteSentAt) / 1000) * 1000;

  // 4. Error: INVALID_BET
  const invalidReqId = c1.send("get_quote", { bet: -5 });
  const invalidBetErr = await c1.next(
    (m) => m.reqId === invalidReqId && m.type === "error",
    "INVALID_BET",
  );
  recorded.errors.INVALID_BET = invalidBetErr;
  recorded.shapes.error = shapeOf(invalidBetErr);

  // 5. Error: INSUFFICIENT_BALANCE (bet 2000 is within [1..5000] but > 1000 balance)
  const bigQuoteReqId = c1.send("get_quote", { bet: 2000 });
  const bigQuote = await c1.next(
    (m) => m.reqId === bigQuoteReqId && m.type === "quote",
    "big quote",
  );
  const insuffReqId = c1.send("place_round", {
    bet: 2000,
    pick: "heads",
    quoteId: bigQuote.quoteId,
  });
  const insuffErr = await c1.next(
    (m) => m.reqId === insuffReqId && m.type === "error",
    "INSUFFICIENT_BALANCE",
  );
  recorded.errors.INSUFFICIENT_BALANCE = insuffErr;

  // 6. place_round -> round + balance_changed
  const placeReqId = c1.send("place_round", {
    bet: 10,
    pick: "heads",
    quoteId: quote.quoteId,
  });
  const roundMsg = await c1.next(
    (m) => m.reqId === placeReqId && m.type === "round",
    "round",
  );
  recorded.messages.round = roundMsg;
  recorded.shapes.round = shapeOf(roundMsg);
  const balanceChanged = await c1.next(
    (m) => m.type === "balance_changed",
    "balance_changed",
  );
  recorded.messages.balance_changed = balanceChanged;
  recorded.shapes.balance_changed = shapeOf(balanceChanged);

  // 7. Error: ROUND_OPEN when placing while a round is open
  const roundOpenReqId = c1.send("place_round", {
    bet: 10,
    pick: "tails",
    quoteId: quote.quoteId,
  });
  const roundOpenErr = await c1.next(
    (m) => m.reqId === roundOpenReqId && m.type === "error",
    "ROUND_OPEN",
  );
  recorded.errors.ROUND_OPEN = roundOpenErr;

  // 8. Simulate drop before ack, then reconnect with same sessionId and observe replay order
  c1.ws.terminate();
  await new Promise((r) => setTimeout(r, 50));

  const c2 = await connectClient(
    makeWsUrl(BASE_URL, "/games/coinflip", {
      userId,
      sessionId: welcome.sessionId,
    }),
  );
  const c2All = [];
  c2.ws.on("message", (raw) => {
    c2All.push(JSON.parse(raw.toString()));
  });
  c2.send("hello", { clientVersion: "m0-probe" });
  const welcomeResumed = await c2.next(
    (m) => m.type === "welcome",
    "resumed welcome",
  );
  await new Promise((r) => setTimeout(r, 100));
  recorded.messages.welcomeResumed = welcomeResumed;
  recorded.reconnectReplayOrder = c2All.map((m) => m.type);

  // 9. ack_round -> acked
  c2.send("ack_round", { roundId: roundMsg.round.id });
  const acked = await c2.next((m) => m.type === "acked", "acked");
  recorded.messages.acked = acked;
  recorded.shapes.acked = shapeOf(acked);

  // 10. Session replacement: connect c3 with same userId & sessionId -> c2 receives session_replaced + close 4009
  const c2ClosePromise = c2.waitClose();
  const c3 = await connectClient(
    makeWsUrl(BASE_URL, "/games/coinflip", {
      userId,
      sessionId: welcome.sessionId,
    }),
  );
  c3.send("hello", { clientVersion: "m0-probe" });
  await c3.next((m) => m.type === "welcome", "c3 welcome");
  const sessionReplaced = await c2.next(
    (m) => m.type === "session_replaced",
    "session_replaced",
  );
  const c2Close = await c2ClosePromise;
  recorded.messages.session_replaced = sessionReplaced;
  recorded.shapes.session_replaced = shapeOf(sessionReplaced);
  recorded.closeCodes.SESSION_REPLACED = c2Close;

  c3.ws.close();

  // 11. Probe MISSING_USER (4001), HELLO_REQUIRED (4002), UNKNOWN_GAME (4004)
  const cNoUser = await connectClient(makeWsUrl(BASE_URL, "/games/coinflip"));
  recorded.closeCodes.MISSING_USER = await cNoUser.waitClose();

  const cNoHello = await connectClient(
    makeWsUrl(BASE_URL, "/games/coinflip", { userId: `${userId}-nohello` }),
  );
  cNoHello.send("ping");
  recorded.closeCodes.HELLO_REQUIRED = await cNoHello.waitClose();

  const cUnknownGame = await connectClient(
    makeWsUrl(BASE_URL, "/games/unknown-game", { userId: `${userId}-ug` }),
  );
  recorded.closeCodes.UNKNOWN_GAME = await cUnknownGame.waitClose();

  // 12. Probe simulated drop (1011) against a separate seeded --faults on mock
  recorded.closeCodes.SIMULATED_DROP = await probeSimulatedDrop(userId);

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(recorded, null, 2) + "\n");
  console.log(`Wrote ${OUT_PATH}`);
}

async function probeSimulatedDrop(userId) {
  const mainPath = path.join(MOCK_DIR, "src", "main.ts");
  if (!fs.existsSync(mainPath)) {
    return {
      covered: false,
      reason: `Mock server not found at ${MOCK_DIR}`,
    };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "coinflip-probe-"));
  const fixturePath = path.join(tmpDir, "drop-probe.json");
  const fixture = {
    seed: "probe-drop-seed",
    startingBalance: 1000,
    tiers: [
      { upTo: 20, multiplier: 1.95 },
      { upTo: null, multiplier: 1.85 },
    ],
    faults: {
      latency: { probability: 0, delayMs: 0 },
      internalError: { probability: 0 },
      socketDrop: { intervalMs: 200, jitterMs: 0 },
      tierShift: { probabilityPerMinute: 0, delta: 0.05 },
      duplicate: { probability: 0 },
    },
  };
  fs.writeFileSync(fixturePath, JSON.stringify(fixture, null, 2));

  const mockProc = spawn(
    process.execPath,
    [
      mainPath,
      "--seed",
      "probe-drop-seed",
      "--faults",
      "on",
      "--fixture",
      fixturePath,
    ],
    {
      cwd: MOCK_DIR,
      env: { ...process.env, PORT: String(FAULT_PROBE_PORT) },
      stdio: "ignore",
    },
  );

  try {
    const faultUrl = `ws://localhost:${FAULT_PROBE_PORT}`;
    const cDrop = await connectWithRetry(
      makeWsUrl(faultUrl, "/games/coinflip", { userId: `${userId}-drop` }),
    );
    const closePromise = cDrop.waitClose();
    cDrop.send("hello", { clientVersion: "m0-probe-drop" });
    await cDrop.next((m) => m.type === "welcome", "drop-probe welcome");
    const dropClose = await Promise.race([
      closePromise,
      new Promise((_, rej) =>
        setTimeout(
          () => rej(new Error("Timeout waiting for 1011 simulated drop")),
          TIMEOUT_MS,
        ),
      ),
    ]);
    return { covered: true, ...dropClose };
  } catch (err) {
    return {
      covered: false,
      reason: err instanceof Error ? err.message : String(err),
    };
  } finally {
    mockProc.kill();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function connectWithRetry(url, timeoutMs = TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      return await connectClient(url);
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw lastErr ?? new Error(`Timed out connecting to ${url}`);
}

run().catch((err) => {
  console.error("Probe failed:", err);
  process.exit(1);
});
