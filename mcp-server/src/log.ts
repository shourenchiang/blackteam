// stdout carries the MCP protocol, so every log line goes to stderr.
export function log(...args: unknown[]): void {
  process.stderr.write(`[blackteam-mcp] ${args.map(a => (typeof a === 'string' ? a : safeStringify(a))).join(' ')}\n`);
}

function safeStringify(v: unknown): string {
  if (v instanceof Error) return v.message;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

/** Route console.log/info/debug (e.g. from dependencies) to stderr so stdout stays protocol-only. */
export function guardStdout(): void {
  const toStderr = (...args: unknown[]) => log(...args);
  console.log = toStderr;
  console.info = toStderr;
  console.debug = toStderr;
}
