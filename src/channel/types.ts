import type { SendPort } from "../outbox.js";

export type Incoming = {
  /** JID to reply to (always the phone-number JID). */
  jid: string;
  /** Sender's phone, digits only with country code. */
  phone: string;
  kind: "text" | "other";
  text?: string;
};

export type ChannelStatus = "connecting" | "connected" | "logged_out";

export interface Channel extends SendPort {
  start(): Promise<void>;
  onMessage(handler: (m: Incoming) => Promise<void>): void;
  /** Canonical WhatsApp JID for a phone number, or null if it has no WhatsApp. */
  resolveJid(phone: string): Promise<string | null>;
  status(): ChannelStatus;
}
