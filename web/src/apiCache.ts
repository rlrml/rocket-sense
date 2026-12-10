/**
 * Bounded O(1) in-memory LRU cache backed by a JavaScript Map.
 *
 * JavaScript Maps iterate in insertion order, so promoting an entry on read or
 * write is a constant-time delete + set, and evicting the least-recently-used
 * entry is `this.entries.keys().next()`.
 */
export class LruCache<K, V> {
  private readonly maxEntries: number;
  private readonly entries = new Map<K, V>();

  constructor(maxEntries: number) {
    if (!Number.isInteger(maxEntries) || maxEntries <= 0) {
      throw new RangeError(`maxEntries must be a positive integer, got ${maxEntries}`);
    }
    this.maxEntries = maxEntries;
  }

  get size(): number {
    return this.entries.size;
  }

  get(key: K): V | undefined {
    if (!this.entries.has(key)) {
      return undefined;
    }
    const value = this.entries.get(key) as V;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  set(key: K, value: V): void {
    if (this.entries.has(key)) {
      this.entries.delete(key);
    }
    this.entries.set(key, value);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value);
    }
  }

  delete(key: K): boolean {
    return this.entries.delete(key);
  }

  deleteWhere(predicate: (key: K, value: V) => boolean): void {
    for (const [key, value] of Array.from(this.entries.entries())) {
      if (predicate(key, value)) {
        this.entries.delete(key);
      }
    }
  }

  clear(): void {
    this.entries.clear();
  }
}

interface TtlEntry<V> {
  value: V;
  expiresAt: number;
}

/**
 * Bounded O(1) in-memory LRU cache with per-entry TTL expiration.
 */
export class TtlLruCache<K, V> {
  private readonly cache: LruCache<K, TtlEntry<V>>;
  private readonly now: () => number;

  constructor(maxEntries: number, now: () => number = () => Date.now()) {
    this.cache = new LruCache<K, TtlEntry<V>>(maxEntries);
    this.now = now;
  }

  get size(): number {
    return this.cache.size;
  }

  get(key: K): V | undefined {
    const entry = this.cache.get(key);
    if (!entry) {
      return undefined;
    }
    if (this.now() >= entry.expiresAt) {
      this.cache.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key: K, value: V, ttlMs: number): void {
    if (ttlMs <= 0) {
      this.cache.delete(key);
      return;
    }
    this.cache.set(key, {
      value,
      expiresAt: this.now() + ttlMs,
    });
  }

  delete(key: K): boolean {
    return this.cache.delete(key);
  }

  deleteWhere(predicate: (key: K, value: V) => boolean): void {
    this.cache.deleteWhere((key, entry) => predicate(key, entry.value));
  }

  clear(): void {
    this.cache.clear();
  }
}

/**
 * Deduplicates concurrent in-flight promises keyed by request identity and
 * tracks an invalidation generation counter so a request that started before
 * an auth change or mutation cannot write stale data back into a cache.
 */
export class InFlightDeduplicator {
  private readonly pending = new Map<string, Promise<unknown>>();
  private currentGeneration = 0;

  get generation(): number {
    return this.currentGeneration;
  }

  get size(): number {
    return this.pending.size;
  }

  run<T>(key: string, factory: () => Promise<T>): Promise<T> {
    const existing = this.pending.get(key);
    if (existing) {
      return existing as Promise<T>;
    }
    const promise = factory().finally(() => {
      if (this.pending.get(key) === promise) {
        this.pending.delete(key);
      }
    });
    this.pending.set(key, promise);
    return promise;
  }

  invalidate(): void {
    this.currentGeneration += 1;
    this.pending.clear();
  }
}
