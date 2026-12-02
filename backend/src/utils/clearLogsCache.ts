import { redis } from "../config/redis.js";

// Each user's cached log pages include a version number in their key.
// Invalidating a user's cache bumps that version (one O(1) INCR), so their old
// entries are simply never read again and expire on their own TTL. Other users'
// caches are untouched, and Redis never has to scan its keyspace.
function versionKey(userId: string): string {
  return `logs:ver:${userId}`;
}

export async function getLogsCacheVersion(userId: string): Promise<string> {
  if (!redis) return "0";

  return (await redis.get(versionKey(userId))) ?? "0";
}

export async function clearLogsCache(userId: string): Promise<void> {
  if (!redis) return;

  await redis.incr(versionKey(userId));
}
