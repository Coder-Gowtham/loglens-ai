import { Router, type Response } from "express";
import { authMiddleware, type AuthRequest } from "../../middlewares/auth.middleware.js";
import { onLogEvent } from "./logEvents.js";

// GET /events — Server-Sent Events stream of the signed-in user's log status changes.
//
// The client sends the JWT in the Authorization header (it reads the stream with
// fetch, not EventSource), so the token never appears in a URL or access log.

const router = Router();

const HEARTBEAT_MS = 25_000;
const MAX_STREAMS_PER_USER = 5;

const openStreams = new Map<string, number>();

function writeEvent(res: Response, event: string, data: unknown) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

router.get("/", authMiddleware, (req: AuthRequest, res) => {
  const userId = req.userId!;
  const current = openStreams.get(userId) ?? 0;

  if (current >= MAX_STREAMS_PER_USER) {
    return res.status(429).json({ message: "Too many open event streams" });
  }

  openStreams.set(userId, current + 1);

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    // Stop reverse proxies (e.g. Nginx) from buffering the stream
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();

  // Ask clients to wait 5 s before reconnecting after a drop
  res.write("retry: 5000\n\n");
  writeEvent(res, "ready", { at: new Date().toISOString() });

  const unsubscribe = onLogEvent((event) => {
    if (event.userId !== userId) return;

    writeEvent(res, "log", {
      logId: event.logId,
      status: event.status,
      at: event.at,
    });
  });

  // Comment lines keep idle connections open through proxies and load balancers
  const heartbeat = setInterval(() => res.write(": ping\n\n"), HEARTBEAT_MS);

  req.on("close", () => {
    clearInterval(heartbeat);
    unsubscribe();

    const remaining = (openStreams.get(userId) ?? 1) - 1;
    if (remaining > 0) openStreams.set(userId, remaining);
    else openStreams.delete(userId);
  });
});

export default router;
