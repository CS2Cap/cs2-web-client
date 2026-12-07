import type { GCClient } from "./client.js";

/** Sends a request and resolves with the first matching reply. `resend` repeats it once at half the timeout. */
export function awaitReply<T>(gc: GCClient, replyType: number, timeoutMs: number, what: string, match: (body: Uint8Array) => T | undefined, send: () => void, resend = false): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => { done(); reject(new Error(`timeout waiting for ${what}`)); }, timeoutMs);
    const retry = resend ? setTimeout(send, timeoutMs / 2) : undefined;
    const off = gc.onGcMessage((type, body) => {
      if (type !== replyType) return;
      const r = match(body);
      if (r === undefined) return;
      done();
      resolve(r);
    });
    const done = () => { clearTimeout(timer); clearTimeout(retry); off(); };
    send();
  });
}
