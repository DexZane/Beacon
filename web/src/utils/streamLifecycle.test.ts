import assert from "node:assert/strict";
import test from "node:test";
import {
  computeStreamBackoffDelay,
  connectStream,
  STREAM_BACKOFF_BASE_MS,
  STREAM_BACKOFF_MAX_MS,
} from "../api/client.ts";
import {
  createVisibilityManagedStream,
  shouldEnableTelemetryStream,
  STREAM_HIDDEN_GRACE_MS,
} from "./streamLifecycle.ts";

class FakeEventTarget {
  private listeners = new Map<string, Set<() => void>>();

  addEventListener(type: string, cb: () => void) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(cb);
  }

  removeEventListener(type: string, cb: () => void) {
    this.listeners.get(type)?.delete(cb);
  }

  dispatch(type: string) {
    for (const cb of [...(this.listeners.get(type) ?? [])]) {
      cb();
    }
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

class FakeVisibilityTarget extends FakeEventTarget {
  visibilityState: DocumentVisibilityState = "visible";

  setState(next: DocumentVisibilityState) {
    this.visibilityState = next;
    this.dispatch("visibilitychange");
  }
}

interface ScheduledTimer {
  id: number;
  ms: number;
  cb: () => void;
  cleared: boolean;
}

function createFakeTimers() {
  let nextId = 1;
  const timers = new Map<number, ScheduledTimer>();
  const recordedDelays: number[] = [];

  const setTimeoutFn = (cb: () => void, ms = 0) => {
    const id = nextId++;
    timers.set(id, { id, ms, cb, cleared: false });
    recordedDelays.push(ms);
    return id as unknown as ReturnType<typeof setTimeout>;
  };

  const clearTimeoutFn = (handle: ReturnType<typeof setTimeout>) => {
    const id = handle as unknown as number;
    const entry = timers.get(id);
    if (entry) {
      entry.cleared = true;
      timers.delete(id);
    }
  };

  const flushNext = () => {
    const first = timers.values().next().value as ScheduledTimer | undefined;
    assert.ok(first, "expected a pending timer");
    timers.delete(first.id);
    first.cb();
    return first.ms;
  };

  return {
    timers,
    recordedDelays,
    setTimeoutFn,
    clearTimeoutFn,
    flushNext,
  };
}

class MockWebSocket {
  static instances: MockWebSocket[] = [];
  url: string;
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  triggerOpen() {
    this.onopen?.();
  }

  triggerClose() {
    this.closed = true;
    this.onclose?.();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.onclose?.();
  }
}

class MockEventSource {
  static instances: MockEventSource[] = [];
  url: string;
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  listeners = new Map<string, Set<(ev: MessageEvent) => void>>();

  constructor(url: string) {
    this.url = url;
    MockEventSource.instances.push(this);
  }

  addEventListener(type: string, cb: (ev: MessageEvent) => void) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(cb);
  }

  triggerOpen() {
    this.onopen?.();
  }

  triggerError() {
    this.onerror?.();
  }

  close() {
    this.closed = true;
  }
}

function withStreamEnv(
  fn: (env: {
    win: FakeEventTarget & { location: { protocol: string; host: string } };
    setOnline: (online: boolean) => void;
    timers: ReturnType<typeof createFakeTimers>;
  }) => void,
) {
  MockWebSocket.instances = [];
  MockEventSource.instances = [];
  const win = Object.assign(new FakeEventTarget(), {
    location: { protocol: "https:", host: "beacon.example" },
  });
  const timers = createFakeTimers();
  let online = true;

  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevNavigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const prevWebSocket = (globalThis as Record<string, unknown>).WebSocket;
  const prevEventSource = (globalThis as Record<string, unknown>).EventSource;
  const prevSetTimeout = globalThis.setTimeout;
  const prevClearTimeout = globalThis.clearTimeout;

  Object.defineProperty(globalThis, "window", {
    value: win,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "navigator", {
    value: {
      get onLine() {
        return online;
      },
    },
    configurable: true,
  });
  (globalThis as Record<string, unknown>).WebSocket = MockWebSocket;
  (globalThis as Record<string, unknown>).EventSource = MockEventSource;
  globalThis.setTimeout = timers.setTimeoutFn as unknown as typeof setTimeout;
  globalThis.clearTimeout = timers.clearTimeoutFn as unknown as typeof clearTimeout;

  try {
    fn({
      win,
      setOnline(next: boolean) {
        online = next;
      },
      timers,
    });
  } finally {
    globalThis.setTimeout = prevSetTimeout;
    globalThis.clearTimeout = prevClearTimeout;
    if (prevWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      Object.defineProperty(globalThis, "window", {
        value: prevWindow,
        configurable: true,
        writable: true,
      });
    }
    if (prevNavigatorDescriptor) {
      Object.defineProperty(globalThis, "navigator", prevNavigatorDescriptor);
    }
    if (prevWebSocket === undefined) {
      delete (globalThis as Record<string, unknown>).WebSocket;
    } else {
      (globalThis as Record<string, unknown>).WebSocket = prevWebSocket;
    }
    if (prevEventSource === undefined) {
      delete (globalThis as Record<string, unknown>).EventSource;
    } else {
      (globalThis as Record<string, unknown>).EventSource = prevEventSource;
    }
  }
}

test("shouldEnableTelemetryStream gates /setup, bootstrapping, and unauthenticated /admin", () => {
  assert.equal(
    shouldEnableTelemetryStream({
      bootstrapping: true,
      initialized: true,
      surface: "public",
      authenticated: false,
    }),
    false,
  );
  assert.equal(
    shouldEnableTelemetryStream({
      bootstrapping: false,
      initialized: false,
      surface: "public",
      authenticated: false,
    }),
    false,
  );
  assert.equal(
    shouldEnableTelemetryStream({
      bootstrapping: false,
      initialized: true,
      surface: "console",
      authenticated: false,
    }),
    false,
  );
  assert.equal(
    shouldEnableTelemetryStream({
      bootstrapping: false,
      initialized: true,
      surface: "public",
      authenticated: false,
    }),
    true,
  );
  assert.equal(
    shouldEnableTelemetryStream({
      bootstrapping: false,
      initialized: true,
      surface: "console",
      authenticated: true,
    }),
    true,
  );
});

test("computeStreamBackoffDelay applies full-jitter exponential backoff starting at 2.5s and capped at 30s", () => {
  assert.equal(STREAM_BACKOFF_BASE_MS, 2500);
  assert.equal(STREAM_BACKOFF_MAX_MS, 30000);

  // Upper bound (random = 1)
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5, 6].map((n) => computeStreamBackoffDelay(n, () => 1)),
    [2500, 5000, 10000, 20000, 30000, 30000, 30000],
  );
  // Mid-range jitter (random = 0.5)
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5].map((n) => computeStreamBackoffDelay(n, () => 0.5)),
    [1250, 2500, 5000, 10000, 15000, 15000],
  );
  // Lower bound (random = 0)
  assert.equal(computeStreamBackoffDelay(4, () => 0), 0);
});

test("connectStream uses shared jittered exponential backoff across WS and SSE fallback and resets on open", () => {
  withStreamEnv(({ timers, win }) => {
    const statuses: boolean[] = [];
    const disconnect = connectStream(
      () => {},
      (connected) => statuses.push(connected),
      { random: () => 1 },
    );

    // Attempt 0: initial WS fails handshake
    assert.equal(MockWebSocket.instances.length, 1);
    assert.equal(MockWebSocket.instances[0].url, "wss://beacon.example/ws/stream");
    MockWebSocket.instances[0].triggerClose();
    assert.deepEqual(timers.recordedDelays, [2500]);

    // Attempt 1: second consecutive WS handshake failure falls back to SSE under shared backoff
    timers.flushNext();
    assert.equal(MockWebSocket.instances.length, 2);
    MockWebSocket.instances[1].triggerClose();
    assert.deepEqual(timers.recordedDelays, [2500, 5000]);
    assert.equal(MockEventSource.instances.length, 0);

    // Attempt 2: SSE opens after backoff, fails, schedules WS with next backoff (10000ms)
    timers.flushNext();
    assert.equal(MockEventSource.instances.length, 1);
    assert.equal(MockEventSource.instances[0].url, "/api/v1/stream");
    MockEventSource.instances[0].triggerError();
    assert.deepEqual(timers.recordedDelays, [2500, 5000, 10000]);

    // Continue failing to verify 20s -> 30s cap
    timers.flushNext(); // WS #3
    MockWebSocket.instances[2].triggerClose();
    timers.flushNext(); // WS #4 -> SSE fallback
    MockWebSocket.instances[3].triggerClose();
    timers.flushNext(); // SSE #2
    MockEventSource.instances[1].triggerError();
    assert.deepEqual(timers.recordedDelays, [2500, 5000, 10000, 20000, 30000, 30000]);

    // Successful WS open resets backoff attempt counter to 0
    timers.flushNext(); // WS #5
    const ws5 = MockWebSocket.instances[4];
    ws5.triggerOpen();
    assert.equal(statuses.at(-1), true);
    ws5.triggerClose();
    assert.equal(timers.recordedDelays.at(-1), 2500);

    // Successful SSE open also resets backoff counter
    timers.flushNext(); // WS #6 fails handshake (wsFailures = 1, attempt 1 -> 5000)
    MockWebSocket.instances[5].triggerClose();
    timers.flushNext(); // WS #7 fails handshake (wsFailures = 2, attempt 2 -> 10000 -> SSE)
    MockWebSocket.instances[6].triggerClose();
    timers.flushNext(); // SSE #3 opens -> resets attempt to 0
    const es3 = MockEventSource.instances[2];
    es3.triggerOpen();
    assert.equal(statuses.at(-1), true);
    es3.triggerError();
    assert.equal(timers.recordedDelays.at(-1), 2500);

    // Cleanup removes listeners and clears pending timers
    disconnect();
    assert.equal(timers.timers.size, 0);
    assert.equal(win.listenerCount("online"), 0);
    assert.equal(win.listenerCount("offline"), 0);
    assert.equal(statuses.at(-1), false);
  });
});

test("connectStream pauses retries when offline, cancels pending timers on offline, and reconnects immediately on online", () => {
  withStreamEnv(({ win, setOnline, timers }) => {
    const statuses: boolean[] = [];
    setOnline(false);

    const disconnect = connectStream(
      () => {},
      (connected) => statuses.push(connected),
      { random: () => 1 },
    );

    // Starts offline -> zero connections and zero timers
    assert.equal(MockWebSocket.instances.length, 0);
    assert.equal(timers.timers.size, 0);
    assert.deepEqual(statuses, [false]);

    // Coming online triggers immediate reconnect
    setOnline(true);
    win.dispatch("online");
    assert.equal(MockWebSocket.instances.length, 1);

    // Failure schedules backoff timer; going offline cancels it
    MockWebSocket.instances[0].triggerClose();
    assert.equal(timers.timers.size, 1);
    setOnline(false);
    win.dispatch("offline");
    assert.equal(timers.timers.size, 0);

    // Returning online immediately opens a fresh WS
    setOnline(true);
    win.dispatch("online");
    assert.equal(MockWebSocket.instances.length, 2);
    MockWebSocket.instances[1].triggerOpen();
    assert.equal(statuses.at(-1), true);

    // Going offline while connected closes the socket and schedules zero retries
    setOnline(false);
    win.dispatch("offline");
    assert.equal(MockWebSocket.instances[1].closed, true);
    assert.equal(timers.timers.size, 0);
    assert.equal(statuses.at(-1), false);

    disconnect();
    assert.equal(win.listenerCount("online"), 0);
    assert.equal(win.listenerCount("offline"), 0);
  });
});

test("createVisibilityManagedStream keeps stream warm under 15s, suspends after 15s, and deduplicates resync on return", async () => {
  const vis = new FakeVisibilityTarget();
  const timers = createFakeTimers();
  let connectCount = 0;
  let disconnectCount = 0;
  let warmFlushCount = 0;
  let suspendCount = 0;
  const statuses: boolean[] = [];

  let resolveResync: (() => void) | null = null;
  let resyncCount = 0;

  const dispose = createVisibilityManagedStream({
    visibilityTarget: vis,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    connect: () => {
      connectCount += 1;
      return () => {
        disconnectCount += 1;
      };
    },
    onVisibleWhileWarm: () => {
      warmFlushCount += 1;
    },
    onSuspend: () => {
      suspendCount += 1;
    },
    onStatusChange: (connected) => {
      statuses.push(connected);
    },
    onResync: () => {
      resyncCount += 1;
      return new Promise<void>((resolve) => {
        resolveResync = resolve;
      });
    },
  });

  // Connects immediately when visible
  assert.equal(connectCount, 1);
  assert.equal(disconnectCount, 0);

  // Brief hide (< 15s) starts 15s timer; returning before it fires keeps stream open
  vis.setState("hidden");
  assert.equal(timers.recordedDelays.at(-1), STREAM_HIDDEN_GRACE_MS);
  assert.equal(timers.timers.size, 1);
  assert.equal(disconnectCount, 0);

  vis.setState("visible");
  assert.equal(timers.timers.size, 0);
  assert.equal(connectCount, 1);
  assert.equal(disconnectCount, 0);
  assert.equal(warmFlushCount, 1);
  assert.equal(resyncCount, 0);

  // Hide >= 15s suspends and disconnects stream
  vis.setState("hidden");
  assert.equal(timers.timers.size, 1);
  timers.flushNext();
  assert.equal(suspendCount, 1);
  assert.equal(disconnectCount, 1);
  assert.equal(statuses.at(-1), false);

  // Returning to visible reconnects immediately and triggers resync
  vis.setState("visible");
  assert.equal(connectCount, 2);
  assert.equal(resyncCount, 1);

  // Rapid hide -> suspend -> visible while resync is still in-flight does not duplicate resync
  vis.setState("hidden");
  timers.flushNext();
  assert.equal(disconnectCount, 2);
  vis.setState("visible");
  assert.equal(connectCount, 3);
  assert.equal(resyncCount, 1, "must not start duplicate concurrent resync");

  // Once in-flight resync resolves, a subsequent suspend/resume can resync again
  resolveResync?.();
  await Promise.resolve();
  await Promise.resolve();
  vis.setState("hidden");
  timers.flushNext();
  vis.setState("visible");
  assert.equal(connectCount, 4);
  assert.equal(resyncCount, 2);

  // Dispose cleans up listener, timers, and active connection
  dispose();
  assert.equal(disconnectCount, 4);
  assert.equal(vis.listenerCount("visibilitychange"), 0);
  assert.equal(timers.timers.size, 0);
});

test("createVisibilityManagedStream starts suspended when initially hidden and connects on first visible", () => {
  const vis = new FakeVisibilityTarget();
  vis.visibilityState = "hidden";
  const timers = createFakeTimers();
  let connectCount = 0;
  let resyncCount = 0;

  const dispose = createVisibilityManagedStream({
    visibilityTarget: vis,
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
    connect: () => {
      connectCount += 1;
      return () => {};
    },
    onResync: () => {
      resyncCount += 1;
    },
  });

  assert.equal(connectCount, 0);
  assert.equal(resyncCount, 0);

  vis.setState("visible");
  assert.equal(connectCount, 1);
  assert.equal(resyncCount, 1);

  dispose();
  assert.equal(vis.listenerCount("visibilitychange"), 0);
});
