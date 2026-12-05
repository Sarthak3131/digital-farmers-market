import express from "express";
import { createServer } from "http";
import { Server } from "socket.io";
import cors from "cors";
import dotenv from "dotenv";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { connectDB } from "./config/db.js";

import User from "./models/User.js";
import Auction from "./models/Auction.js";
import authRoutes from "./routes/authRoutes.js";
import auctionRoutes from "./routes/auctionRoutes.js";
import productRoutes from "./routes/productRoutes.js";
import adminRoutes from "./routes/adminRoutes.js";
import orderRoutes from "./routes/orderRoutes.js";
import farmerRoutes from "./routes/farmerRoutes.js";
import {
  recoverPendingOrderRestorations,
  runBoundedStartupRecovery,
  getRecoveryOperationalStatus,
  isTransactionSupportedTopology,
  beginRecoveryShutdown,
  waitForActiveRecoverySweep,
} from "./controllers/orderController.js";
import {
  recoverPendingKycCleanupTasks,
  runBoundedKycCleanupRecovery,
  getKycCleanupOperationalStatusWithCounts,
  beginKycCleanupShutdown,
  waitForActiveKycCleanupSweep,
} from "./controllers/adminKycController.js";
import { createGracefulShutdownHandler } from "./utils/gracefulShutdown.js";
import { notFound, errorHandler } from "./middleware/errorMiddleware.js";
import { globalApiLimiter } from "./middleware/rateLimiter.js";
import { mongoSanitize } from "./middleware/mongoSanitize.js";
import { validateEnv, assertProductionReplicaSetTopology } from "./config/validateEnv.js";

dotenv.config();

// Validate required environment variables at boot
validateEnv();

// Initialize App & Server
const app = express();
const httpServer = createServer(app);

// Enable reverse proxy trust for accurate client IP resolution behind NGINX
app.set("trust proxy", 1);

// Environment-based explicit CORS origins (SEC-06)
const defaultAllowedOrigins = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://localhost:5000",
  "http://127.0.0.1:5000"
];

const envAllowedOrigins = process.env.CLIENT_URL
  ? process.env.CLIENT_URL.split(",").map((o) => o.trim())
  : [];

const allowedOrigins = [...new Set([...defaultAllowedOrigins, ...envAllowedOrigins])];

const corsOptions = {
  origin: (origin, callback) => {
    // Allow non-browser callers (curl, postman, server-to-server) with undefined origin
    if (!origin || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    return callback(new Error(`CORS error: Origin '${origin}' is not allowed by CORS policy.`));
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With"]
};

// CORS Configuration for Socket.io
const io = new Server(httpServer, {
  cors: {
    origin: allowedOrigins,
    methods: ["GET", "POST", "PUT", "DELETE"],
    credentials: true
  }
});

app.use(cors(corsOptions));
app.use(express.json());
// SEC-07: Sanitize user input against NoSQL operator injection
app.use(mongoSanitize());

// Root Information Endpoint
app.get("/", (req, res) => {
  res.json({
    status: "ok",
    message: "TerraFresh Digital Farmers Market API running successfully",
    version: "1.0.0"
  });
});

// Process Liveness Probe (does not depend on database)
app.get("/health", (req, res) => {
  res.status(200).json({
    status: "ok",
    uptime: Math.floor(process.uptime()),
    timestamp: new Date().toISOString()
  });
});

// Application Readiness Probe (verifies database connectivity, stock recovery & KYC cleanup status)
app.get("/api/health", async (req, res) => {
  const isDbReady = mongoose.connection.readyState === 1;
  if (!isDbReady) {
    return res.status(503).json({
      status: "unhealthy",
      database: "disconnected",
      kycCleanupRecovery: await getKycCleanupOperationalStatusWithCounts(),
      timestamp: new Date().toISOString()
    });
  }

  const stockRecovery = getRecoveryOperationalStatus();
  const kycCleanupRecovery = await getKycCleanupOperationalStatusWithCounts();
  const isDegraded =
    kycCleanupRecovery.status === "degraded" ||
    kycCleanupRecovery.status === "timed_out" ||
    kycCleanupRecovery.status === "unavailable" ||
    stockRecovery.state === "degraded" ||
    stockRecovery.state === "timed_out";

  res.status(200).json({
    status: isDegraded ? "degraded" : "healthy",
    database: "connected",
    transactionsSupported: isTransactionSupportedTopology(),
    stockRecovery,
    kycCleanupRecovery,
    timestamp: new Date().toISOString()
  });
});

// Apply global API rate limiter
app.use("/api", globalApiLimiter);

// Routes
app.use("/api/auth", authRoutes);
app.use("/api/auctions", auctionRoutes);
app.use("/api/products", productRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/farmer", farmerRoutes);

// Global Error Handling Middleware
app.use(notFound);
app.use(errorHandler);

// Socket.io JWT Handshake Authentication Middleware (SEC-04)
io.use(async (socket, next) => {
  try {
    const token =
      socket.handshake.auth?.token ||
      socket.handshake.headers?.authorization?.replace(/^Bearer\s+/i, "");

    if (!token) {
      return next(new Error("Authentication error: Missing token"));
    }

    const decoded = jwt.verify(
      token,
      process.env.JWT_SECRET || "your_jwt_secret_key_here_change_in_production"
    );

    const user = await User.findById(decoded.id).select("-password");
    if (!user) {
      return next(new Error("Authentication error: User not found"));
    }

    if (user.isActive === false) {
      return next(new Error("Authentication error: Account deactivated"));
    }

    socket.user = user;
    next();
  } catch (err) {
    return next(new Error("Authentication error: Invalid or expired token"));
  }
});

// Socket.io Logic
app.set("io", io);

io.on("connection", (socket) => {
  const userId = socket.user._id.toString();
  const role = socket.user.role;

  // Join personal user room for private isolated notifications
  socket.join(`user_${userId}`);

  // Role-based room assignment
  if (role === "admin") {
    socket.join("admin_room");
  } else if (role === "farmer") {
    socket.join("farmer_room");
  }

  // Validated and authorized room joining for auctions
  socket.on("join_auction", async (auctionId, callback) => {
    try {
      if (!auctionId || typeof auctionId !== "string" || !mongoose.Types.ObjectId.isValid(auctionId)) {
        if (typeof callback === "function") callback({ error: "Invalid auction room identifier" });
        return socket.emit("error_message", { message: "Invalid auction room identifier" });
      }

      const auction = await Auction.findById(auctionId);
      if (!auction) {
        if (typeof callback === "function") callback({ error: "Auction not found" });
        return socket.emit("error_message", { message: "Auction not found" });
      }

      socket.join(auctionId);
      if (typeof callback === "function") callback({ success: true, room: auctionId });
    } catch (err) {
      if (typeof callback === "function") callback({ error: "Failed to join auction room" });
    }
  });

  socket.on("disconnect", () => {
    // Client disconnected
  });
});

// Start Server & Lifecycle Management
let serverInstance = null;
let recoveryInterval = null;
let periodicRecoveryAbortController = null;
let isShuttingDown = false;

const STARTUP_RECOVERY_TIMEOUT_MS = Math.max(
  1000,
  Number(process.env.STARTUP_RECOVERY_TIMEOUT_MS) || 10000
);
const RECOVERY_SWEEP_INTERVAL_MS = Math.max(
  5000,
  Number(process.env.RECOVERY_SWEEP_INTERVAL_MS) || 30000
);

const startServer = async () => {
  try {
    await connectDB();
    console.log("MongoDB Connected");

    // Step 4D-E5F: Enforce transaction-capable Replica Set topology in production
    assertProductionReplicaSetTopology(isTransactionSupportedTopology());

    // Step 4D-D1C & E5B: Await bounded startup recovery BEFORE accepting HTTP traffic
    await runBoundedStartupRecovery({ timeoutMs: STARTUP_RECOVERY_TIMEOUT_MS });
    await runBoundedKycCleanupRecovery({ timeoutMs: STARTUP_RECOVERY_TIMEOUT_MS });

    // Schedule periodic resumable recovery sweep (skipIfRunning prevents overlap with timed-out startup sweep)
    recoveryInterval = setInterval(() => {
      if (isShuttingDown || mongoose.connection.readyState !== 1) return;
      if (!periodicRecoveryAbortController || periodicRecoveryAbortController.signal.aborted) {
        periodicRecoveryAbortController = new AbortController();
      }
      const sweepSignal = periodicRecoveryAbortController.signal;

      if (isTransactionSupportedTopology()) {
        recoverPendingOrderRestorations({
          batchSize: 50,
          respectBackoff: true,
          maxDurationMs: 15000,
          signal: sweepSignal,
          skipIfRunning: true,
        }).catch((err) => {
          console.error("Periodic stock restoration sweep warning:", err.message);
        });
      }
      recoverPendingKycCleanupTasks({
        limit: 25,
        maxDurationMs: 15000,
        signal: sweepSignal,
        skipIfRunning: true,
      }).catch((err) => {
        console.error("Periodic KYC cleanup recovery sweep warning:", err.message);
      });
    }, RECOVERY_SWEEP_INTERVAL_MS);
    recoveryInterval.unref();

    const PORT = process.env.PORT || 5000;
    serverInstance = httpServer.listen(PORT, "0.0.0.0", () =>
      console.log(`Server running on port ${PORT} (0.0.0.0)`)
    );
  } catch (err) {
    console.error("MongoDB Connection Error:", err);
    process.exit(1);
  }
};

const SHUTDOWN_RECOVERY_GRACE_MS = Math.min(
  5000,
  Math.max(500, Number(process.env.SHUTDOWN_RECOVERY_GRACE_MS) || 3000)
);

// Graceful Shutdown Handler for Container Orchestration (SIGTERM / SIGINT)
const shutdownHandler = createGracefulShutdownHandler({
  getIo: () => io,
  getServerInstance: () => serverInstance,
  getRecoveryInterval: () => recoveryInterval,
  clearRecoveryInterval: (interval) => {
    clearInterval(interval);
    recoveryInterval = null;
    isShuttingDown = true;
    if (periodicRecoveryAbortController) {
      periodicRecoveryAbortController.abort();
      periodicRecoveryAbortController = null;
    }
  },
  beginRecoveryShutdown: () => {
    isShuttingDown = true;
    if (periodicRecoveryAbortController) {
      periodicRecoveryAbortController.abort();
      periodicRecoveryAbortController = null;
    }
    beginRecoveryShutdown();
    beginKycCleanupShutdown();
  },
  waitForActiveRecoverySweep: async (graceMs) => {
    const [orderRes, kycRes] = await Promise.all([
      waitForActiveRecoverySweep(graceMs),
      waitForActiveKycCleanupSweep(graceMs),
    ]);
    return {
      waited: Boolean(orderRes?.waited || kycRes?.waited),
      completed: Boolean(
        (orderRes?.completed ?? Boolean(orderRes)) &&
          (kycRes?.completed ?? Boolean(kycRes))
      ),
      timedOut: Boolean(orderRes?.timedOut || kycRes?.timedOut),
      orderRecovery: orderRes,
      kycCleanupRecovery: kycRes,
    };
  },
  closeDatabase: () => mongoose.connection.close(false),
  recoveryGraceMs: SHUTDOWN_RECOVERY_GRACE_MS,
  forceTimeoutMs: 10000,
});

export const handleShutdown = (signal = "SIGTERM", callback) => {
  shutdownHandler(signal, callback);
};

process.on("SIGTERM", () => handleShutdown("SIGTERM"));
process.on("SIGINT", () => handleShutdown("SIGINT"));

startServer();

export { app, httpServer, io };
