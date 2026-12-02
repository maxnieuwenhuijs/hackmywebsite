export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { devFlag, ignoredDevFlags } = await import("@/lib/dev-flags");
  const ignored = ignoredDevFlags();
  if (ignored.length) {
    console.error(
      `[startup] Development switches are set on a non-local deployment and are IGNORED: ${ignored.join(", ")}. Remove them from the environment.`,
    );
  }

  const { startScheduler } = await import("@/lib/scheduler");
  startScheduler();

  if (devFlag("DEMO_MODE")) {
    const { startMockWorker } = await import("@/lib/mock-worker");
    startMockWorker();
  }
}
