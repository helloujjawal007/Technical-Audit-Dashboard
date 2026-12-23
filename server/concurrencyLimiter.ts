const DEFAULT_GLOBAL_CONCURRENCY = Math.max(1, Number(process.env.AUDIT_GLOBAL_CONCURRENCY) || 32);
const DEFAULT_PER_HOST_CONCURRENCY = Math.max(1, Number(process.env.AUDIT_PER_HOST_CONCURRENCY) || 6);

class AsyncSemaphore {
  private active = 0;
  private queue: Array<() => void> = [];

  constructor(private readonly maxConcurrent: number) {}

  async acquire(): Promise<() => void> {
    if (this.active < this.maxConcurrent) {
      this.active++;
      return () => this.release();
    }
    return new Promise<() => void>((resolve) => {
      this.queue.push(() => {
        this.active++;
        resolve(() => this.release());
      });
    });
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.queue.shift();
    if (next) next();
  }

  get inFlight(): number {
    return this.active;
  }

  get waiting(): number {
    return this.queue.length;
  }
}

const globalLimiter = new AsyncSemaphore(DEFAULT_GLOBAL_CONCURRENCY);
const hostLimiters = new Map<string, { semaphore: AsyncSemaphore; lastUsed: number }>();
const MAX_HOST_LIMITERS = 500;

function getHostKey(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase() || "unknown";
  } catch {
    return "unknown";
  }
}

function getHostSemaphore(host: string): AsyncSemaphore {
  const existing = hostLimiters.get(host);
  if (existing) {
    existing.lastUsed = Date.now();
    // Refresh insertion order for LRU pruning
    hostLimiters.delete(host);
    hostLimiters.set(host, existing);
    return existing.semaphore;
  }

  // Evict oldest idle host limiters so the map stays bounded
  while (hostLimiters.size >= MAX_HOST_LIMITERS) {
    let evicted = false;
    for (const [k, entry] of hostLimiters.entries()) {
      if (entry.semaphore.inFlight === 0 && entry.semaphore.waiting === 0) {
        hostLimiters.delete(k);
        evicted = true;
        break;
      }
    }
    if (!evicted) break;
  }

  const created = { semaphore: new AsyncSemaphore(DEFAULT_PER_HOST_CONCURRENCY), lastUsed: Date.now() };
  hostLimiters.set(host, created);
  return created.semaphore;
}

/**
 * Runs an outbound fetch/crawl task under both the global concurrency cap
 * and the per-host politeness cap so simultaneous crawls cannot exhaust
 * event-loop resources or overwhelm a single target domain.
 */
export async function runWithCrawlLimits<T>(targetUrl: string, fn: () => Promise<T>): Promise<T> {
  const host = getHostKey(targetUrl);
  const hostSem = getHostSemaphore(host);

  const releaseGlobal = await globalLimiter.acquire();
  let releaseHost: (() => void) | null = null;
  try {
    releaseHost = await hostSem.acquire();
    return await fn();
  } finally {
    if (releaseHost) releaseHost();
    releaseGlobal();
  }
}

export function getCrawlLimiterConfig() {
  return {
    globalMax: DEFAULT_GLOBAL_CONCURRENCY,
    perHostMax: DEFAULT_PER_HOST_CONCURRENCY,
    globalInFlight: globalLimiter.inFlight,
    globalWaiting: globalLimiter.waiting,
    trackedHosts: hostLimiters.size,
  };
}
