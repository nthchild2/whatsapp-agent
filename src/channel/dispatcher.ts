import type { Incoming } from "./types.js";

type Handler = (m: Incoming) => Promise<void>;

/**
 * Holds incoming messages until a handler is registered (the router needs the
 * owner's JID, which is only known once WhatsApp is connected), then delivers
 * them in order.
 */
export function createDispatcher() {
  let handler: Handler | null = null;
  const buffer: Incoming[] = [];

  return {
    async push(m: Incoming): Promise<void> {
      if (handler) await handler(m);
      else buffer.push(m);
    },
    async setHandler(h: Handler): Promise<void> {
      handler = h;
      for (const m of buffer.splice(0)) await h(m);
    },
  };
}
