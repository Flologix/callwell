import "server-only";

// In-memory fixed-window limiter. Fine for a single server; use Redis when you run several instances.
const buckets = new Map<string, { count: number; resetAt: number }>();

export function isLimited(key: string, max: number) {
  const b = buckets.get(key);
  return Boolean(b && b.resetAt > Date.now() && b.count >= max);
}

export function hit(key: string, windowMs: number) {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || b.resetAt <= now) buckets.set(key, { count: 1, resetAt: now + windowMs });
  else b.count++;
  if (buckets.size > 10_000) for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
}

export function clear(key: string) {
  buckets.delete(key);
}
