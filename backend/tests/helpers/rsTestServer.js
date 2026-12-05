import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import express from "express";
import mongoose from "mongoose";

import User from "../../models/User.js";
import Product from "../../models/Product.js";
import Order from "../../models/Order.js";
import StockRestorationLedger from "../../models/StockRestorationLedger.js";
import orderRoutes from "../../routes/orderRoutes.js";
import productRoutes from "../../routes/productRoutes.js";
import { notFound, errorHandler } from "../../middleware/errorMiddleware.js";
import {
  isTransactionSupportedTopology,
  getRecoveryOperationalStatus,
} from "../../controllers/orderController.js";

const getFreePort = () =>
  new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });

const resolveMongodBinary = () => {
  if (process.env.MONGOD_BIN && fs.existsSync(process.env.MONGOD_BIN)) {
    return process.env.MONGOD_BIN;
  }
  const baseWin = "C:\\Program Files\\MongoDB\\Server";
  if (fs.existsSync(baseWin)) {
    const versions = fs.readdirSync(baseWin).sort().reverse();
    for (const v of versions) {
      const candidate = path.join(baseWin, v, "bin", "mongod.exe");
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return "mongod";
};

/**
 * Starts an isolated ephemeral single-node MongoDB replica set + Express test server
 * bound to default Mongoose models so controller/transaction integration tests run cleanly
 * without mutating local dev or production databases.
 */
export const startIsolatedReplicaSetApp = async (options = {}) => {
  const { dbName = "terrafresh_rs_test", prefix = "terrafresh-rs-" } = options;

  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }

  const rsPort = await getFreePort();
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const mongodBin = resolveMongodBinary();

  const mongodProc = spawn(
    mongodBin,
    ["--replSet", "rs0", "--port", String(rsPort), "--dbpath", dbDir, "--bind_ip", "127.0.0.1"],
    { stdio: ["ignore", "pipe", "pipe"] }
  );

  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Timed out starting mongod")), 20000);
    mongodProc.stdout.on("data", (chunk) => {
      if (chunk.toString().includes("Waiting for connections")) {
        clearTimeout(timeout);
        resolve();
      }
    });
    mongodProc.on("error", (err) => {
      clearTimeout(timeout);
      reject(err);
    });
    mongodProc.on("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`mongod exited prematurely with code ${code}`));
    });
  });

  const initConn = await mongoose
    .createConnection(`mongodb://127.0.0.1:${rsPort}/${dbName}?directConnection=true`)
    .asPromise();
  await initConn.db.admin().command({
    replSetInitiate: { _id: "rs0", members: [{ _id: 0, host: `127.0.0.1:${rsPort}` }] },
  });
  for (let i = 0; i < 40; i++) {
    const hello = await initConn.db.admin().command({ hello: 1 });
    if (hello.isWritablePrimary) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  await initConn.close();

  await mongoose.connect(`mongodb://127.0.0.1:${rsPort}/${dbName}?replicaSet=rs0`);
  await Promise.all([
    User.ensureIndexes(),
    Product.ensureIndexes(),
    Order.ensureIndexes(),
    StockRestorationLedger.ensureIndexes(),
  ]);

  const app = express();
  app.use(express.json());
  app.get("/api/health", (req, res) => {
    res.json({
      status: "healthy",
      database: "connected",
      transactionsSupported: isTransactionSupportedTopology(),
      stockRecovery: getRecoveryOperationalStatus(),
    });
  });
  app.use("/api/products", productRoutes);
  app.use("/api/orders", orderRoutes);
  app.use(notFound);
  app.use(errorHandler);

  const httpPort = await getFreePort();
  const httpServer = app.listen(httpPort, "127.0.0.1");
  await new Promise((r) => httpServer.once("listening", r));
  const baseUrl = `http://127.0.0.1:${httpPort}`;

  const stop = async () => {
    if (httpServer) {
      await new Promise((r) => httpServer.close(r));
    }
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
    if (mongodProc && mongodProc.exitCode === null) {
      mongodProc.kill("SIGTERM");
      await new Promise((r) => mongodProc.once("exit", r));
    }
    if (dbDir && fs.existsSync(dbDir)) {
      fs.rmSync(dbDir, { recursive: true, force: true });
    }
  };

  return { app, httpServer, baseUrl, rsPort, stop };
};

/**
 * Starts an isolated ephemeral STANDALONE MongoDB instance (Topology: Single, NO --replSet)
 * + Express test server for verifying fail-closed 503 behavior without depending on port 5000.
 */
export const startIsolatedStandaloneApp = async (options = {}) => {
  const { dbName = "terrafresh_standalone_test", prefix = "terrafresh-sa-" } = options;

  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }

  const dbPort = await getFreePort();
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const mongodBin = resolveMongodBinary();

  const mongodProc = spawn(
    mongodBin,
    ["--port", String(dbPort), "--dbpath", dbDir, "--bind_ip", "127.0.0.1"],
    { stdio: ["ignore", "pipe", "pipe"] }
  );

  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Timed out starting standalone mongod")), 20000);
    mongodProc.stdout.on("data", (chunk) => {
      if (chunk.toString().includes("Waiting for connections")) {
        clearTimeout(timeout);
        resolve();
      }
    });
    mongodProc.on("error", (err) => {
      clearTimeout(timeout);
      reject(err);
    });
    mongodProc.on("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`standalone mongod exited prematurely with code ${code}`));
    });
  });

  await mongoose.connect(`mongodb://127.0.0.1:${dbPort}/${dbName}`);

  const app = express();
  app.use(express.json());
  app.get("/api/health", (req, res) => {
    res.json({
      status: "healthy",
      database: "connected",
      transactionsSupported: isTransactionSupportedTopology(),
      stockRecovery: getRecoveryOperationalStatus(),
    });
  });
  app.use("/api/products", productRoutes);
  app.use("/api/orders", orderRoutes);
  app.use(notFound);
  app.use(errorHandler);

  const httpPort = await getFreePort();
  const httpServer = app.listen(httpPort, "127.0.0.1");
  await new Promise((r) => httpServer.once("listening", r));
  const baseUrl = `http://127.0.0.1:${httpPort}`;

  const stop = async () => {
    if (httpServer) {
      await new Promise((r) => httpServer.close(r));
    }
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
    if (mongodProc && mongodProc.exitCode === null) {
      mongodProc.kill("SIGTERM");
      await new Promise((r) => mongodProc.once("exit", r));
    }
    if (dbDir && fs.existsSync(dbDir)) {
      fs.rmSync(dbDir, { recursive: true, force: true });
    }
  };

  return { app, httpServer, baseUrl, dbPort, stop };
};
