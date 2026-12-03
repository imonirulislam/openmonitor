/**
 * An access-log line with its secrets removed: the heartbeat token is the path,
 * and query strings carry `?unlock=` and tenant hosts.
 */
export function redactLogLine(line: string): string {
  return line.replace(/\?\S*/, "").replace(/(\/v1\/heartbeats\/)[^\s/?#]+/i, "$1[redacted]");
}
