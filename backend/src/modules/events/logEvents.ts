import { EventEmitter } from "node:events";
import type { Redis } from "ioredis";
import { redis } from "../../config/redis.js";
import { createRedisConnection } from "../../utils/redisConnection.js";

// Real-time log status events.
//
// Any process (API or worker) publishes to a Redis channel. Every API process
// subscribes to that channel once and fans each event out to its open
// Server-Sent Events streams. Without Redis (DISABLE_REDIS=true) events stay
// in-process, which is enough because analysis then runs inside the API too.

export type LogEventStatus =
  | "pending"
  | "processing"
  | "completed"
  | "failed"
  | "skipped"
  | "updated"
  | "deleted";

export type LogEvent = {
  userId: string;
  logId: string;
  status: LogEventStatus;
  at: string;
};

const CHANNEL = "loglens:log-events";

const localBus = new EventEmitter();
localBus.setMaxListeners(0);

let subscriber: Redis | null = null;

export async function publishLogEvent(
  event: Omit<LogEvent, "at">
): Promise<void> {
  const payload: LogEvent = { ...event, at: new Date().toISOString() };

  if (!redis) {
    localBus.emit("event", payload);
    return;
  }

  try {
    await redis.publish(CHANNEL, JSON.stringify(payload));
  } catch (error) {
    console.error("Failed to publish log event:", error);
    // Still reach streams connected to this process.
    localBus.emit("event", payload);
  }
}

function ensureSubscriber() {
  if (subscriber || !redis) return;

  // A connection in subscriber mode can't run other commands, so it gets its own.
  subscriber = createRedisConnection();

  subscriber.on("message", (_channel, message) => {
    try {
      localBus.emit("event", JSON.parse(message) as LogEvent);
    } catch (error) {
      console.error("Ignoring malformed log event:", error);
    }
  });

  subscriber.on("error", (error) => {
    console.error("Log event subscriber error:", error);
  });

  subscriber.subscribe(CHANNEL).catch((error) => {
    console.error("Failed to subscribe to log events:", error);
  });
}

export function onLogEvent(listener: (event: LogEvent) => void): () => void {
  ensureSubscriber();
  localBus.on("event", listener);

  return () => {
    localBus.off("event", listener);
  };
}
