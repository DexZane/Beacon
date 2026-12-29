import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  appendTerminalOutputChunks,
  scheduleAnimationFrame,
  stripAnsi,
  TERMINAL_OUTPUT_MAX_CHARS,
  TERMINAL_OUTPUT_TRIM_CHARS,
} from "./terminalOutputBuffer.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webSrcDir = path.resolve(__dirname, "..");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(webSrcDir, relPath), "utf8");
}

function makeBurstFrames(count: number, bytesPerFrame = 512): string[] {
  const frames: string[] = [];
  for (let i = 0; i < count; i++) {
    const prefix = `\x1b[32m[${String(i).padStart(4, "0")}]\x1b[0m `;
    const padLen = Math.max(0, bytesPerFrame - prefix.length - 1);
    frames.push(`${prefix}${"x".repeat(padLen)}\n`);
  }
  return frames;
}

test("stripAnsi removes ANSI CSI escape sequences while preserving text", () => {
  assert.equal(
    stripAnsi("\x1b[31mERROR\x1b[0m: \x1b[1;33mdisk full\x1b[0m\n"),
    "ERROR: disk full\n",
  );
  assert.equal(stripAnsi("plain text"), "plain text");
});

test("appendTerminalOutputChunks coalesces 500-frame bursts with exact 100k tail equivalence and drastically fewer commits", () => {
  const frames = makeBurstFrames(500, 512);

  // Baseline unbatched per-frame updates
  let unbatched = "";
  let unbatchedCommits = 0;
  let unbatchedCharsWritten = 0;
  for (const frame of frames) {
    unbatched = appendTerminalOutputChunks(unbatched, [frame]);
    unbatchedCommits++;
    unbatchedCharsWritten += unbatched.length;
  }

  // Batched updates (16 frames per animation frame)
  let batched = "";
  let batchedCommits = 0;
  let batchedCharsWritten = 0;
  const batchSize = 16;
  for (let i = 0; i < frames.length; i += batchSize) {
    batched = appendTerminalOutputChunks(batched, frames.slice(i, i + batchSize));
    batchedCommits++;
    batchedCharsWritten += batched.length;
  }

  assert.equal(unbatchedCommits, 500);
  assert.equal(batchedCommits, Math.ceil(500 / batchSize));
  assert.ok(batchedCommits <= 32, `expected <= 32 commits, got ${batchedCommits}`);
  assert.ok(
    batchedCharsWritten < unbatchedCharsWritten / 10,
    `expected >10x reduction in written chars (${batchedCharsWritten} vs ${unbatchedCharsWritten})`,
  );

  // Exact 100,000-char tail equivalence with unbatched updates
  assert.ok(unbatched.length >= TERMINAL_OUTPUT_TRIM_CHARS);
  assert.ok(batched.length >= TERMINAL_OUTPUT_TRIM_CHARS);
  assert.ok(batched.length <= TERMINAL_OUTPUT_MAX_CHARS);
  assert.equal(
    batched.slice(-TERMINAL_OUTPUT_TRIM_CHARS),
    unbatched.slice(-TERMINAL_OUTPUT_TRIM_CHARS),
  );
});

test("appendTerminalOutputChunks strips ANSI sequences split across batched chunks and handles empty input", () => {
  assert.equal(appendTerminalOutputChunks("abc", []), "abc");
  assert.equal(appendTerminalOutputChunks("abc", ["", ""]), "abc");

  // Split ANSI CSI sequence across two chunks in the same batch
  const result = appendTerminalOutputChunks("start ", ["\x1b[38;5;", "196mred\x1b[0m end"]);
  assert.equal(result, "start red end");
});

test("scheduleAnimationFrame uses requestAnimationFrame when available and supports cancellation", () => {
  const scheduled = new Map<number, FrameRequestCallback>();
  let nextId = 1;
  let cancelledId: number | null = null;
  let called = 0;

  const cancel = scheduleAnimationFrame(
    () => {
      called++;
    },
    {
      requestAnimationFrameFn: (cb) => {
        const id = nextId++;
        scheduled.set(id, cb);
        return id;
      },
      cancelAnimationFrameFn: (id) => {
        cancelledId = id;
        scheduled.delete(id);
      },
    },
  );

  assert.equal(scheduled.size, 1);
  assert.equal(called, 0);

  // Cancel before frame fires
  cancel();
  cancel(); // idempotent
  assert.equal(cancelledId, 1);
  assert.equal(scheduled.size, 0);

  // Schedule and fire normally
  scheduleAnimationFrame(
    () => {
      called++;
    },
    {
      requestAnimationFrameFn: (cb) => {
        const id = nextId++;
        scheduled.set(id, cb);
        return id;
      },
      cancelAnimationFrameFn: (id) => {
        scheduled.delete(id);
      },
    },
  );
  for (const cb of [...scheduled.values()]) cb(16);
  assert.equal(called, 1);
});

test("scheduleAnimationFrame falls back to 16ms setTimeout when requestAnimationFrame is unavailable", () => {
  const timers = new Map<number, { cb: () => void; ms: number }>();
  let nextId = 1;
  let called = 0;

  const cancel = scheduleAnimationFrame(
    () => {
      called++;
    },
    {
      setTimeoutFn: ((cb: () => void, ms?: number) => {
        const id = nextId++;
        timers.set(id, { cb, ms: ms ?? 0 });
        return id as unknown as ReturnType<typeof setTimeout>;
      }) as typeof setTimeout,
      clearTimeoutFn: ((id: ReturnType<typeof setTimeout>) => {
        timers.delete(id as unknown as number);
      }) as typeof clearTimeout,
    },
  );

  assert.equal(timers.size, 1);
  assert.equal(timers.get(1)?.ms, 16);

  // Cancel stops timer callback
  cancel();
  assert.equal(timers.size, 0);
  assert.equal(called, 0);

  // Schedule and let timer fire
  scheduleAnimationFrame(
    () => {
      called++;
    },
    {
      setTimeoutFn: ((cb: () => void, ms?: number) => {
        const id = nextId++;
        timers.set(id, { cb, ms: ms ?? 0 });
        return id as unknown as ReturnType<typeof setTimeout>;
      }) as typeof setTimeout,
      clearTimeoutFn: ((id: ReturnType<typeof setTimeout>) => {
        timers.delete(id as unknown as number);
      }) as typeof clearTimeout,
    },
  );
  for (const entry of [...timers.values()]) entry.cb();
  assert.equal(called, 1);
});

test("regression: NodeTerminalModal batches pty.out chunks and auto-scroll, flushes on close/command, and cancels on clear/unmount", () => {
  const src = readSrc("components/NodeTerminalModal.tsx");

  assert.match(src, /appendTerminalOutputChunks/);
  assert.match(src, /scheduleAnimationFrame/);
  assert.match(src, /const\s+pendingChunksRef\s*=\s*useRef<string\[\]>\(\[\]\);/);
  assert.match(src, /enqueueOutputChunk\(msg\.data\)/);
  assert.match(src, /msg\.type\s*===\s*"pty\.close"[\s\S]*?flushPendingOutput\(\)/);
  assert.match(src, /ws\.onclose\s*=\s*\(\)\s*=>\s*\{\s*flushPendingOutput\(\);/);
  assert.match(src, /runCommand\s*=\s*\(rawLine:\s*string\)\s*=>\s*\{[\s\S]*?flushPendingOutput\(\);[\s\S]*?setOutput\(/);
  assert.match(src, /cancelPendingOutputFlush\(\);\s*setOutput\(""\);/);
  assert.match(src, /cancelScrollRef\.current\?\.\(\);/);
  // Existing live regions on Badge and <pre> remain intact
  assert.match(src, /role="status"\s+aria-live="polite"/);
  assert.match(src, /role="log"\s+aria-live="polite"/);
});
