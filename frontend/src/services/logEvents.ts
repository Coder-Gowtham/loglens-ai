import { API_URL } from "./api";

export type LogEvent = {
  logId: string;
  status: string;
  at: string;
};

type Handlers = {
  onEvent: (event: LogEvent) => void;
  onConnectionChange?: (connected: boolean) => void;
};

const MIN_RETRY_MS = 2000;
const MAX_RETRY_MS = 30000;

// Subscribes to the API's Server-Sent Events stream (GET /events).
//
// Uses fetch instead of EventSource so the JWT goes in the Authorization header
// rather than the URL. Reconnects automatically with backoff. Returns a function
// that closes the stream.
export function subscribeToLogEvents({ onEvent, onConnectionChange }: Handlers) {
  let stopped = false;
  let controller: AbortController | null = null;
  let retryMs = MIN_RETRY_MS;
  let retryTimer: number | undefined;

  const setConnected = (connected: boolean) => onConnectionChange?.(connected);

  function handleBlock(block: string) {
    let eventName = "message";
    const dataLines: string[] = [];

    for (const line of block.split("\n")) {
      if (line.startsWith(":")) continue; // heartbeat comment
      if (line.startsWith("event:")) eventName = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }

    if (eventName === "ready") {
      retryMs = MIN_RETRY_MS;
      setConnected(true);
      return;
    }

    if (eventName === "log" && dataLines.length > 0) {
      try {
        onEvent(JSON.parse(dataLines.join("\n")) as LogEvent);
      } catch {
        // ignore malformed events
      }
    }
  }

  async function connect() {
    const token = localStorage.getItem("token");
    if (stopped || !token) return;

    controller = new AbortController();

    try {
      const response = await fetch(`${API_URL}/events`, {
        headers: {
          Accept: "text/event-stream",
          Authorization: `Bearer ${token}`,
        },
        signal: controller.signal,
      });

      if (response.status === 401) {
        // Session expired: let the app log out, and don't retry
        localStorage.removeItem("token");
        window.dispatchEvent(new Event("unauthorized"));
        stopped = true;
        return;
      }

      if (!response.ok || !response.body) {
        throw new Error(`Event stream failed with status ${response.status}`);
      }

      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";

      while (!stopped) {
        const { value, done } = await reader.read();
        if (done) break;

        buffer += value.replace(/\r\n/g, "\n");

        let boundary = buffer.indexOf("\n\n");
        while (boundary !== -1) {
          handleBlock(buffer.slice(0, boundary));
          buffer = buffer.slice(boundary + 2);
          boundary = buffer.indexOf("\n\n");
        }
      }
    } catch {
      // network error or abort; handled below
    }

    setConnected(false);

    if (!stopped) {
      retryTimer = window.setTimeout(connect, retryMs);
      retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
    }
  }

  connect();

  return () => {
    stopped = true;
    window.clearTimeout(retryTimer);
    controller?.abort();
  };
}
