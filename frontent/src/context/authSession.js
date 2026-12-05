export const SAFE_USER_FIELDS = [
  "_id",
  "name",
  "email",
  "phone",
  "role",
  "isVerified",
  "isActive",
  "kycStatus",
  "farmName",
  "location",
  "farmAddress",
  "farmSizeAcres",
  "primaryCrops",
  "bio",
  "createdAt",
  "updatedAt",
];

export const sanitizeUserForClient = (rawUser) => {
  if (!rawUser || typeof rawUser !== "object") return null;
  const clean = {};
  for (const key of SAFE_USER_FIELDS) {
    if (rawUser[key] !== undefined) {
      clean[key] = rawUser[key];
    }
  }
  return clean;
};

export const normalizeStoredToken = (val) => {
  if (!val || val === "null" || val === "undefined" || typeof val !== "string") {
    return null;
  }
  return val;
};

const readStoredToken = (storage) =>
  normalizeStoredToken(storage.getItem("token")) || normalizeStoredToken(storage.getItem("jwt"));

/**
 * Manages auth token/user state with a monotonic session epoch guard so stale
 * in-flight refresh responses can never overwrite or clear a newer session.
 */
export const createAuthSessionManager = ({
  apiUrl,
  storage,
  fetchImpl = (...args) => fetch(...args),
  onStateChange = () => {},
}) => {
  let sessionEpoch = 0;
  let activeToken = readStoredToken(storage);
  let activeUser = null;
  let refreshing = false;
  let authError = null;
  let inFlightRefresh = null; // { epoch, token, promise }

  const getState = () => ({
    user: activeUser,
    token: activeToken,
    refreshing,
    authError,
    sessionEpoch,
  });

  const emitState = () => {
    onStateChange({
      user: activeUser,
      token: activeToken,
      refreshing,
      authError,
    });
  };

  const clearSessionStorage = ({ error = null } = {}) => {
    sessionEpoch += 1;
    activeToken = null;
    activeUser = null;
    refreshing = false;
    authError = error;
    inFlightRefresh = null;
    storage.removeItem("token");
    storage.removeItem("jwt");
    storage.removeItem("user");
    emitState();
  };

  const commitSession = (nextToken, rawUser) => {
    const sanitized = sanitizeUserForClient(rawUser);
    sessionEpoch += 1;
    activeToken = nextToken;
    activeUser = sanitized;
    refreshing = false;
    authError = null;
    inFlightRefresh = null;
    storage.setItem("token", nextToken);
    storage.removeItem("jwt");
    storage.setItem("user", JSON.stringify(sanitized));
    emitState();
    return sanitized;
  };

  const refreshUser = (tokenOverride = null) => {
    const explicitToken = normalizeStoredToken(tokenOverride);
    const targetToken = explicitToken || activeToken || readStoredToken(storage);

    if (!targetToken) {
      clearSessionStorage({ error: null });
      return Promise.resolve({ success: false, message: "No active authentication token." });
    }

    const capturedEpoch = sessionEpoch;

    // Coalesce concurrent refreshes ONLY when they belong to the exact same session epoch and token
    if (
      inFlightRefresh &&
      inFlightRefresh.epoch === capturedEpoch &&
      inFlightRefresh.token === targetToken
    ) {
      return inFlightRefresh.promise;
    }

    const isStale = () => {
      if (sessionEpoch !== capturedEpoch) return true;
      const currentStored = readStoredToken(storage);
      if (!explicitToken) {
        return activeToken !== targetToken || currentStored !== targetToken;
      }
      return currentStored !== targetToken;
    };

    const execPromise = (async () => {
      if (isStale()) {
        return { success: false, stale: true, message: "Session changed before refresh." };
      }

      refreshing = true;
      authError = null;
      emitState();

      try {
        const response = await fetchImpl(`${apiUrl}/auth/me`, {
          headers: { Authorization: `Bearer ${targetToken}` },
        });

        if (isStale()) {
          return { success: false, stale: true, message: "Session changed during refresh." };
        }

        if (response.status === 401 || response.status === 403) {
          let msg = "Session expired. Please sign in again.";
          try {
            const errBody = await response.json();
            if (errBody?.message) msg = errBody.message;
          } catch {
            // Ignore malformed JSON error payload
          }

          if (isStale()) {
            return { success: false, stale: true, message: "Session changed during error handling." };
          }

          clearSessionStorage({ error: msg });
          return { success: false, status: response.status, message: msg };
        }

        if (!response.ok) {
          const msg = "Unable to verify session with server.";
          if (isStale()) {
            return { success: false, stale: true, message: "Session changed during refresh." };
          }
          authError = msg;
          emitState();
          return { success: false, status: response.status, message: msg };
        }

        const data = await response.json();
        if (isStale()) {
          return { success: false, stale: true, message: "Session changed after refresh response." };
        }

        const sanitized = sanitizeUserForClient(data);
        activeToken = targetToken;
        activeUser = sanitized;
        authError = null;
        storage.setItem("token", targetToken);
        storage.setItem("user", JSON.stringify(sanitized));
        emitState();
        return { success: true, user: sanitized };
      } catch (err) {
        if (isStale()) {
          return { success: false, stale: true, message: "Session changed during network error." };
        }
        const msg = "Network error while verifying session.";
        authError = msg;
        emitState();
        return { success: false, message: err?.message || msg };
      } finally {
        if (inFlightRefresh?.promise === execPromise) {
          inFlightRefresh = null;
        }
        if (!isStale()) {
          refreshing = false;
          emitState();
        }
      }
    })();

    inFlightRefresh = {
      epoch: capturedEpoch,
      token: targetToken,
      promise: execPromise,
    };

    return execPromise;
  };

  const initAuth = async () => {
    const storedToken = readStoredToken(storage);
    if (!storedToken) {
      clearSessionStorage({ error: null });
      return { initialized: true, authenticated: false };
    }

    if (!normalizeStoredToken(storage.getItem("token"))) {
      storage.setItem("token", storedToken);
    }
    activeToken = storedToken;

    const result = await refreshUser(storedToken);
    if (!result.success && !result.stale && result.status !== 401 && result.status !== 403) {
      const savedUser = storage.getItem("user");
      if (savedUser) {
        try {
          activeUser = sanitizeUserForClient(JSON.parse(savedUser));
          activeToken = storedToken;
          emitState();
        } catch {
          clearSessionStorage({ error: null });
        }
      }
    }

    return { initialized: true, result };
  };

  const login = async (email, password, expectedRole) => {
    try {
      authError = null;
      emitState();

      const payload = { email, password };
      if (expectedRole) {
        payload.expectedRole = expectedRole;
      }

      const response = await fetchImpl(`${apiUrl}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.message || "Login failed");
      }
      if (!data.user || !data.token) {
        throw new Error("Invalid response from server: Token or user data missing");
      }

      const sanitized = commitSession(data.token, data.user);
      return { success: true, role: sanitized.role, user: sanitized };
    } catch (error) {
      return { success: false, message: error.message };
    }
  };

  const register = async (name, email, password, role) => {
    try {
      authError = null;
      emitState();

      const response = await fetchImpl(`${apiUrl}/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, password, role }),
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.message || "Registration failed");
      }
      if (!data.user || !data.token) {
        throw new Error("Invalid response from server: Token or user data missing");
      }

      const sanitized = commitSession(data.token, data.user);
      return { success: true, role: sanitized.role, user: sanitized };
    } catch (error) {
      return { success: false, message: error.message };
    }
  };

  const logout = () => {
    clearSessionStorage({ error: null });
  };

  return {
    getState,
    initAuth,
    refreshUser,
    login,
    register,
    logout,
    clearSessionStorage,
  };
};
