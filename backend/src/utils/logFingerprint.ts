import { createHash } from "node:crypto";

// Turns a log message into a stable "shape" so repeats of the same error match,
// even though their timestamps, IDs, numbers and addresses differ.
//
//   "2026-12-02T10:42:17Z Failed checkout orderId=ORD-58213 user=usr_9f31c2"
//   "2026-12-03T08:01:55Z Failed checkout orderId=ORD-60001 user=usr_aa12b7"
//   both → "<ts> failed checkout orderid=ord-<n> user=<id>"
export function normalizeLogMessage(message: string): string {
  return (
    message
      // ISO-8601 / "YYYY-MM-DD HH:MM:SS" timestamps
      .replace(
        /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?/gi,
        "<ts>"
      )
      // UUIDs
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<uuid>")
      // Email addresses
      .replace(/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, "<email>")
      // IPv4 addresses (with optional port)
      .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, "<ip>")
      // Numbers with units (1842ms, 2.5s, 512MB, 99%) before the mixed-token rule below
      .replace(/\b\d+(?:\.\d+)?(ms|s|sec|secs|m|min|h|kb|mb|gb|tb|b|bytes)\b/gi, "<n>$1")
      .replace(/\b\d+(?:\.\d+)?%/g, "<n>%")
      // Hex values and long hex strings (hashes, object ids)
      .replace(/\b0x[0-9a-f]+\b/gi, "<hex>")
      .replace(/\b[0-9a-f]{12,}\b/gi, "<hex>")
      // Mixed letter/digit tokens with 2+ digits (usr_9f31c2, req7a8b9)
      .replace(/\b(?=\w*\d\w*\d)(?=\w*[a-z])\w{6,}\b/gi, "<id>")
      // Any remaining numbers (ids, counts, durations, line numbers)
      .replace(/\d+/g, "<n>")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase()
  );
}

export function fingerprintLog(input: {
  level: string;
  source?: string | null;
  message: string;
}): string {
  const key = [
    input.level.toLowerCase(),
    (input.source ?? "").trim().toLowerCase(),
    normalizeLogMessage(input.message),
  ].join("|");

  return createHash("sha256").update(key).digest("hex");
}
