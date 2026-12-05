import { test, describe } from "node:test";
import assert from "node:assert";
import {
  createAuthSessionManager,
  sanitizeUserForClient,
} from "../../frontent/src/context/authSession.js";

const createMemoryStorage = (initial = {}) => {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    dump: () => Object.fromEntries(map.entries()),
  };
};

const createDeferred = () => {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const jsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

describe("PHASE 8C STEP 4D-E1B: AuthContext Session Epoch & Refresh Reliability (Frontend Unit)", () => {
  const API_URL = "http://127.0.0.1:5000/api";

  test("1. Stale Session A refresh returning 200 AFTER Session B login CANNOT overwrite Session B", async () => {
    const storage = createMemoryStorage({
      token: "token-A",
      user: JSON.stringify({ _id: "uA", name: "User A", role: "farmer" }),
    });
    const refreshDeferred = createDeferred();
    let fetchCalls = 0;

    const fetchMock = async (url) => {
      fetchCalls += 1;
      if (url.endsWith("/auth/me")) {
        return refreshDeferred.promise;
      }
      if (url.endsWith("/auth/login")) {
        return jsonResponse(200, {
          token: "token-B",
          user: { _id: "uB", name: "User B", role: "farmer", isVerified: true, kycStatus: "verified" },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const manager = createAuthSessionManager({ apiUrl: API_URL, storage, fetchImpl: fetchMock });

    const refreshAPromise = manager.refreshUser();
    const loginBRes = await manager.login("b@farm.com", "pass", "farmer");
    assert.strictEqual(loginBRes.success, true);

    // Late 200 from Session A arrives after Session B logged in
    refreshDeferred.resolve(
      jsonResponse(200, { _id: "uA", name: "User A", role: "farmer", isVerified: false })
    );
    const refreshARes = await refreshAPromise;

    assert.strictEqual(refreshARes.stale, true);
    assert.strictEqual(fetchCalls, 2);
    assert.strictEqual(manager.getState().token, "token-B");
    assert.strictEqual(manager.getState().user._id, "uB");
    assert.strictEqual(storage.getItem("token"), "token-B");
    assert.strictEqual(JSON.parse(storage.getItem("user"))._id, "uB");
  });

  test("2. Stale Session A refresh returning 401 AFTER Session B login/register CANNOT clear Session B", async () => {
    const storage = createMemoryStorage({
      token: "token-A",
      user: JSON.stringify({ _id: "uA", name: "User A", role: "farmer" }),
    });
    const refreshDeferred = createDeferred();

    const fetchMock = async (url) => {
      if (url.endsWith("/auth/me")) return refreshDeferred.promise;
      if (url.endsWith("/auth/login")) {
        return jsonResponse(200, {
          token: "token-B",
          user: { _id: "uB", name: "User B", role: "farmer", kycStatus: "not_submitted" },
        });
      }
      if (url.endsWith("/auth/register")) {
        return jsonResponse(201, {
          token: "token-C",
          user: { _id: "uC", name: "User C", role: "farmer", kycStatus: "not_submitted" },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const manager = createAuthSessionManager({ apiUrl: API_URL, storage, fetchImpl: fetchMock });

    const refreshAPromise = manager.refreshUser();
    await manager.login("b@farm.com", "pass", "farmer");

    refreshDeferred.resolve(jsonResponse(401, { message: "Old token revoked" }));
    const staleResult = await refreshAPromise;

    assert.strictEqual(staleResult.stale, true);
    assert.strictEqual(manager.getState().token, "token-B");
    assert.strictEqual(manager.getState().user._id, "uB");
    assert.strictEqual(storage.getItem("token"), "token-B");

    // Also test register replacing session while refresh is in flight
    const storage2 = createMemoryStorage({ token: "token-A2" });
    const deferred2 = createDeferred();
    const manager2 = createAuthSessionManager({
      apiUrl: API_URL,
      storage: storage2,
      fetchImpl: async (url) => (url.endsWith("/auth/me") ? deferred2.promise : fetchMock(url)),
    });
    const p2 = manager2.refreshUser();
    await manager2.register("User C", "c@farm.com", "pass", "farmer");
    deferred2.resolve(jsonResponse(403, { message: "Account suspended" }));
    const res2 = await p2;
    assert.strictEqual(res2.stale, true);
    assert.strictEqual(manager2.getState().token, "token-C");
    assert.strictEqual(manager2.getState().user._id, "uC");
  });

  test("3. Stale Session A refresh returning 200 AFTER logout CANNOT restore user or token", async () => {
    const storage = createMemoryStorage({
      token: "token-A",
      user: JSON.stringify({ _id: "uA", name: "User A", role: "farmer" }),
    });
    const refreshDeferred = createDeferred();

    const manager = createAuthSessionManager({
      apiUrl: API_URL,
      storage,
      fetchImpl: async () => refreshDeferred.promise,
    });

    const refreshPromise = manager.refreshUser();
    manager.logout();

    refreshDeferred.resolve(
      jsonResponse(200, { _id: "uA", name: "User A", role: "farmer", isVerified: true })
    );
    const res = await refreshPromise;

    assert.strictEqual(res.stale, true);
    assert.strictEqual(manager.getState().token, null);
    assert.strictEqual(manager.getState().user, null);
    assert.strictEqual(storage.getItem("token"), null);
    assert.strictEqual(storage.getItem("user"), null);
  });

  test("4. Concurrent refreshUser calls within the SAME session coalesce onto one network request", async () => {
    const storage = createMemoryStorage({ token: "token-A" });
    const deferred = createDeferred();
    let meFetchCount = 0;

    const manager = createAuthSessionManager({
      apiUrl: API_URL,
      storage,
      fetchImpl: async () => {
        meFetchCount += 1;
        return deferred.promise;
      },
    });

    const p1 = manager.refreshUser();
    const p2 = manager.refreshUser();
    assert.strictEqual(p1, p2, "Same-session concurrent calls must share the same promise");
    assert.strictEqual(meFetchCount, 1);

    deferred.resolve(jsonResponse(200, { _id: "uA", name: "User A", role: "farmer" }));
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.strictEqual(r1.success, true);
    assert.strictEqual(r2.success, true);
    assert.strictEqual(meFetchCount, 1);
  });

  test("5. Refresh calls across DIFFERENT sessions do NOT share promises and stale finally does NOT clear newer refresh", async () => {
    const storage = createMemoryStorage({ token: "token-A" });
    const deferredA = createDeferred();
    const deferredB = createDeferred();
    let meCalls = 0;

    const manager = createAuthSessionManager({
      apiUrl: API_URL,
      storage,
      fetchImpl: async (url, opts) => {
        if (url.endsWith("/auth/login")) {
          return jsonResponse(200, {
            token: "token-B",
            user: { _id: "uB", name: "User B", role: "farmer" },
          });
        }
        if (url.endsWith("/auth/me")) {
          meCalls += 1;
          return opts?.headers?.Authorization === "Bearer token-A"
            ? deferredA.promise
            : deferredB.promise;
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    });

    const pA = manager.refreshUser();
    await manager.login("b@farm.com", "pass", "farmer");
    const pB1 = manager.refreshUser();
    const pB2 = manager.refreshUser();

    assert.notStrictEqual(pA, pB1, "New session must NOT join old session's pending refresh");
    assert.strictEqual(pB1, pB2, "Same new session must still coalesce");
    assert.strictEqual(meCalls, 2);

    // Resolve A while B is still in flight; A's finally must NOT reset refreshing or clear B's in-flight tracker
    deferredA.resolve(jsonResponse(200, { _id: "uA", name: "User A", role: "farmer" }));
    const resA = await pA;
    assert.strictEqual(resA.stale, true);
    assert.strictEqual(manager.getState().refreshing, true, "B refresh is still active");

    // Calling refreshUser again for B while B is still running must STILL join pB1
    const pB3 = manager.refreshUser();
    assert.strictEqual(pB3, pB1, "Old finally must not have cleared Session B's inFlightRefresh");
    assert.strictEqual(meCalls, 2);

    deferredB.resolve(
      jsonResponse(200, { _id: "uB", name: "User B Verified", role: "farmer", isVerified: true })
    );
    const resB = await pB1;
    assert.strictEqual(resB.success, true);
    assert.strictEqual(manager.getState().refreshing, false);
    assert.strictEqual(manager.getState().user.name, "User B Verified");
  });

  test("6. Transient 5xx / network failure preserves valid session and sanitizes cached user; active 401/403 clears session", async () => {
    const cachedWithSecrets = {
      _id: "uA",
      name: "Cached Farmer",
      role: "farmer",
      isVerified: true,
      password: "hashed_secret_should_strip",
      documents: [{ docType: "Aadhar" }],
      riskScore: "High",
    };

    // Network failure on initAuth -> preserves session & strips unsafe cached keys
    const netStorage = createMemoryStorage({
      token: "token-net",
      user: JSON.stringify(cachedWithSecrets),
    });
    const netManager = createAuthSessionManager({
      apiUrl: API_URL,
      storage: netStorage,
      fetchImpl: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    await netManager.initAuth();
    assert.strictEqual(netManager.getState().token, "token-net");
    assert.strictEqual(netManager.getState().user.name, "Cached Farmer");
    assert.strictEqual(netManager.getState().user.password, undefined);
    assert.strictEqual(netManager.getState().user.documents, undefined);
    assert.strictEqual(netManager.getState().user.riskScore, undefined);
    assert.ok(netManager.getState().authError);

    // 503 during active refresh -> preserves session
    const s5xx = createMemoryStorage({
      token: "token-503",
      user: JSON.stringify(sanitizeUserForClient(cachedWithSecrets)),
    });
    const m5xx = createAuthSessionManager({
      apiUrl: API_URL,
      storage: s5xx,
      fetchImpl: async () => jsonResponse(503, { message: "Service unavailable" }),
    });
    const r503 = await m5xx.refreshUser();
    assert.strictEqual(r503.success, false);
    assert.strictEqual(r503.status, 503);
    assert.strictEqual(s5xx.getItem("token"), "token-503");

    // Active 401 -> clears session safely
    const r401Manager = createAuthSessionManager({
      apiUrl: API_URL,
      storage: createMemoryStorage({ token: "token-bad", user: "{}" }),
      fetchImpl: async () => jsonResponse(401, { message: "Invalid token" }),
    });
    const r401 = await r401Manager.refreshUser();
    assert.strictEqual(r401.success, false);
    assert.strictEqual(r401.status, 401);
    assert.strictEqual(r401Manager.getState().token, null);
    assert.strictEqual(r401Manager.getState().user, null);
  });
});
