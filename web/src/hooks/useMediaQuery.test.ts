import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  MEDIA_QUERY_MD,
  MEDIA_QUERY_SM,
  getMediaQuerySnapshot,
  subscribeMediaQuery,
  useMediaQuery,
} from "./useMediaQuery.ts";

interface MockMql {
  media: string;
  matches: boolean;
  addEventListenerCount: number;
  removeEventListenerCount: number;
  addListenerCount: number;
  removeListenerCount: number;
  dispatchChange: (nextMatches: boolean) => void;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
  addListener?: (listener: () => void) => void;
  removeListener?: (listener: () => void) => void;
}

function createMockMatchMedia(initialMatches: Record<string, boolean>, legacy = false) {
  const mqlByQuery = new Map<string, MockMql>();
  let matchMediaCalls = 0;

  const matchMedia = (query: string) => {
    matchMediaCalls += 1;
    const existing = mqlByQuery.get(query);
    if (existing) return existing;

    const listeners = new Set<() => void>();
    const mql: MockMql = {
      media: query,
      matches: Boolean(initialMatches[query]),
      addEventListenerCount: 0,
      removeEventListenerCount: 0,
      addListenerCount: 0,
      removeListenerCount: 0,
      dispatchChange(nextMatches: boolean) {
        mql.matches = nextMatches;
        for (const fn of Array.from(listeners)) {
          fn();
        }
      },
    };

    if (legacy) {
      mql.addListener = (listener: () => void) => {
        mql.addListenerCount += 1;
        listeners.add(listener);
      };
      mql.removeListener = (listener: () => void) => {
        mql.removeListenerCount += 1;
        listeners.delete(listener);
      };
    } else {
      mql.addEventListener = (type: string, listener: () => void) => {
        if (type === "change") {
          mql.addEventListenerCount += 1;
          listeners.add(listener);
        }
      };
      mql.removeEventListener = (type: string, listener: () => void) => {
        if (type === "change") {
          mql.removeEventListenerCount += 1;
          listeners.delete(listener);
        }
      };
    }

    mqlByQuery.set(query, mql);
    return mql;
  };

  return {
    matchMedia,
    getMql: (query: string) => mqlByQuery.get(query),
    getCallCount: () => matchMediaCalls,
  };
}

function withMockWindow(
  mockWindow: { matchMedia?: unknown } | undefined,
  fn: () => void,
) {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  if (mockWindow === undefined) {
    Reflect.deleteProperty(globalThis, "window");
  } else {
    Object.defineProperty(globalThis, "window", {
      value: mockWindow,
      configurable: true,
      writable: true,
    });
  }
  try {
    fn();
  } finally {
    if (prevDescriptor) {
      Object.defineProperty(globalThis, "window", prevDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, "window");
    }
  }
}

test("exports Tailwind v4 default sm and md breakpoint queries", () => {
  assert.equal(MEDIA_QUERY_SM, "(min-width: 640px)");
  assert.equal(MEDIA_QUERY_MD, "(min-width: 768px)");
});

test("falls back safely when window or matchMedia is unavailable", () => {
  withMockWindow(undefined, () => {
    assert.equal(getMediaQuerySnapshot(MEDIA_QUERY_MD), false);
    assert.equal(getMediaQuerySnapshot(MEDIA_QUERY_MD, true), true);
    const unsubscribe = subscribeMediaQuery(MEDIA_QUERY_MD, () => {});
    assert.doesNotThrow(() => unsubscribe());

    function Probe({ fallback }: { fallback?: boolean }) {
      const matched = useMediaQuery(MEDIA_QUERY_MD, fallback);
      return createElement("span", null, String(matched));
    }
    assert.equal(renderToStaticMarkup(createElement(Probe)), "<span>false</span>");
    assert.equal(
      renderToStaticMarkup(createElement(Probe, { fallback: true })),
      "<span>true</span>",
    );
  });

  withMockWindow({}, () => {
    assert.equal(getMediaQuerySnapshot(MEDIA_QUERY_SM), false);
    const unsubscribe = subscribeMediaQuery(MEDIA_QUERY_SM, () => {});
    assert.doesNotThrow(() => unsubscribe());
  });
});

test("responds to modern addEventListener change events, shares listeners, and cleans up on last unmount", () => {
  const mock = createMockMatchMedia({ [MEDIA_QUERY_MD]: true }, false);

  withMockWindow({ matchMedia: mock.matchMedia }, () => {
    assert.equal(getMediaQuerySnapshot(MEDIA_QUERY_MD), true);

    let callsA = 0;
    let callsB = 0;
    const unsubA = subscribeMediaQuery(MEDIA_QUERY_MD, () => {
      callsA += 1;
    });
    const unsubB = subscribeMediaQuery(MEDIA_QUERY_MD, () => {
      callsB += 1;
    });

    const mql = mock.getMql(MEDIA_QUERY_MD);
    assert.ok(mql, "expected MediaQueryList to be created");
    assert.equal(mql.addEventListenerCount, 1, "should share one native listener across mounts");
    assert.equal(mql.removeEventListenerCount, 0);

    mql.dispatchChange(false);
    assert.equal(getMediaQuerySnapshot(MEDIA_QUERY_MD), false);
    assert.equal(callsA, 1);
    assert.equal(callsB, 1);

    // Unmounting first subscriber keeps shared listener active for the second subscriber
    unsubA();
    assert.equal(mql.removeEventListenerCount, 0);

    mql.dispatchChange(true);
    assert.equal(getMediaQuerySnapshot(MEDIA_QUERY_MD), true);
    assert.equal(callsA, 1);
    assert.equal(callsB, 2);

    // Unmounting last subscriber detaches native listener cleanly
    unsubB();
    assert.equal(mql.removeEventListenerCount, 1);

    // Subsequent events no longer notify unmounted listeners
    mql.dispatchChange(false);
    assert.equal(callsA, 1);
    assert.equal(callsB, 2);
  });
});

test("supports legacy addListener / removeListener fallback and cleans up on unmount", () => {
  const mock = createMockMatchMedia({ [MEDIA_QUERY_SM]: false }, true);

  withMockWindow({ matchMedia: mock.matchMedia }, () => {
    let calls = 0;
    const unsubscribe = subscribeMediaQuery(MEDIA_QUERY_SM, () => {
      calls += 1;
    });

    const mql = mock.getMql(MEDIA_QUERY_SM);
    assert.ok(mql, "expected legacy MediaQueryList to be created");
    assert.equal(mql.addListenerCount, 1);
    assert.equal(mql.removeListenerCount, 0);

    mql.dispatchChange(true);
    assert.equal(getMediaQuerySnapshot(MEDIA_QUERY_SM), true);
    assert.equal(calls, 1);

    unsubscribe();
    assert.equal(mql.removeListenerCount, 1);

    mql.dispatchChange(false);
    assert.equal(calls, 1);
  });
});
