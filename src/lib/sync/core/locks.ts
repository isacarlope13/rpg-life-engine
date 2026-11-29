/**
 * Coordinación entre pestañas. Web Locks (Chromium, Safari 15.4+, PWA) con degradación
 * a un bloqueo en memoria (misma pestaña/pruebas) si la API no existe.
 */
export interface SyncLockProvider {
  /** Espera el turno y ejecuta fn en exclusión mutua. */
  run<T>(name: string, fn: () => Promise<T>): Promise<T>;
  /** Ejecuta fn solo si el bloqueo está libre; si no, devuelve ran:false sin esperar. */
  tryRun<T>(name: string, fn: () => Promise<T>): Promise<{ ran: true; value: T } | { ran: false }>;
}

interface LockManagerLike {
  request<T>(name: string, opts: { ifAvailable?: boolean; mode?: string }, cb: (lock: unknown) => Promise<T>): Promise<T>;
}

export function createWebLockProvider(manager: LockManagerLike): SyncLockProvider {
  return {
    run: (name, fn) => manager.request(name, { mode: "exclusive" }, () => fn()),
    async tryRun(name, fn) {
      let ran = false;
      const value = await manager.request(name, { ifAvailable: true, mode: "exclusive" }, async (lock) => {
        if (!lock) return undefined as never;
        ran = true;
        return fn();
      });
      return ran ? { ran: true, value } : { ran: false };
    },
  };
}

export function createMemoryLockProvider(): SyncLockProvider {
  const held = new Set<string>();
  const tails = new Map<string, Promise<unknown>>();
  return {
    run(name, fn) {
      const prev = tails.get(name) ?? Promise.resolve();
      const next = prev.then(fn, fn);
      tails.set(name, next.catch(() => undefined));
      return next;
    },
    async tryRun(name, fn) {
      if (held.has(name)) return { ran: false };
      held.add(name);
      try { return { ran: true, value: await fn() }; } finally { held.delete(name); }
    },
  };
}

export function createBestLockProvider(nav?: { locks?: LockManagerLike }): SyncLockProvider {
  return nav?.locks ? createWebLockProvider(nav.locks) : createMemoryLockProvider();
}
