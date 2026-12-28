export type Scope = "inventory" | "settings" | "policies" | "incidents" | "lb" | "full";

// Combine a burst of changes without postponing an update indefinitely.
// Changes arriving during a read trigger one more pass after that read settles.
export function createSyncQueue(read: (scopes: ReadonlySet<Scope>) => Promise<void>) {
  const pending = new Set<Scope>();
  let timer: number | undefined;
  let running = false;
  let disposed = false;

  function schedule(delay = 120) {
    if (disposed || running || timer !== undefined || !pending.size) return;
    timer = window.setTimeout(async () => {
      timer = undefined;
      const batch = new Set(pending);
      pending.clear();
      running = true;
      try {
        await read(batch);
      } finally {
        running = false;
        schedule();
      }
    }, delay);
  }

  return {
    request(scope: Scope) {
      if (disposed) return;
      pending.add(scope);
      schedule(scope === "full" ? 0 : 120);
    },
    dispose() {
      disposed = true;
      pending.clear();
      window.clearTimeout(timer);
    },
  };
}
