import { setTimeout as delay } from "node:timers/promises";
import { BortClient } from "../core/client.js";

/** Observe the ordinary chat contract; never start a daemon or submit work. */
export async function waitForCoordinator(sockPath: string, timeoutMs = 60_000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  let lastError: unknown;
  while (performance.now() < deadline) {
    try {
      const remaining = Math.max(1, Math.ceil(deadline - performance.now()));
      const client = await BortClient.connect(sockPath, undefined, AbortSignal.timeout(remaining));
      client.close();
      return;
    } catch (error) {
      lastError = error;
    }
    const remaining = deadline - performance.now();
    if (remaining > 0) await delay(Math.min(250, remaining));
  }
  throw new Error(`Coordinator did not serve a conversation snapshot within ${timeoutMs}ms: ${String(lastError)}`);
}
