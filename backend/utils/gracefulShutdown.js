/**
 * Creates a bounded graceful shutdown handler that stops periodic recovery sweeps,
 * prevents new sweeps from starting, gives any in-flight recovery sweep a short grace
 * window to finish committing, closes HTTP/Socket.io, and closes MongoDB cleanly.
 */
export const createGracefulShutdownHandler = ({
  getIo,
  getServerInstance,
  getRecoveryInterval,
  clearRecoveryInterval,
  beginRecoveryShutdown,
  waitForActiveRecoverySweep,
  closeDatabase,
  recoveryGraceMs = 3000,
  forceTimeoutMs = 10000,
  exitProcess = (code) => process.exit(code),
}) => {
  let shuttingDown = false;

  return (signal = "SIGTERM", callback) => {
    if (shuttingDown) return;
    shuttingDown = true;

    const interval = getRecoveryInterval?.();
    if (interval) {
      clearRecoveryInterval?.(interval);
    }
    beginRecoveryShutdown?.();

    console.log(`\nReceived ${signal}. Initiating graceful shutdown...`);

    const forceTimer = setTimeout(() => {
      console.error("Graceful shutdown timed out. Forcing process exit.");
      if (callback) callback(new Error("Shutdown timeout"));
      else exitProcess(1);
    }, forceTimeoutMs);
    forceTimer.unref?.();

    const io = getIo?.();
    if (io) {
      try {
        io.close(() => console.log("Socket.io connections closed."));
      } catch (ioErr) {
        console.warn("Socket.io close warning:", ioErr.message);
      }
    }

    const finalizeDbAndExit = async () => {
      try {
        const waitRes = await waitForActiveRecoverySweep?.(recoveryGraceMs);
        if (waitRes?.timedOut) {
          console.warn(
            `Graceful shutdown: active recovery sweep did not finish within ${recoveryGraceMs}ms grace window; closing DB cleanly.`
          );
        }
        await closeDatabase?.();
        console.log("MongoDB connection closed cleanly.");
        clearTimeout(forceTimer);
        if (callback) callback(null, waitRes);
        else exitProcess(0);
      } catch (dbErr) {
        console.error("Error closing MongoDB connection:", dbErr);
        clearTimeout(forceTimer);
        if (callback) callback(dbErr);
        else exitProcess(1);
      }
    };

    const serverInstance = getServerInstance?.();
    if (serverInstance) {
      serverInstance.close(() => {
        console.log("HTTP server closed.");
        void finalizeDbAndExit();
      });
    } else {
      void finalizeDbAndExit();
    }
  };
};
