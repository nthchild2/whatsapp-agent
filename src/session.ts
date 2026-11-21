import type { Session } from "./types.js";

const SESSION_TTL_MS = 30 * 60 * 1000;
const sessions = new Map<string, Session>();

export function getSession(phoneNumber: string): Session {
  const existing = sessions.get(phoneNumber);
  if (existing && Date.now() - existing.lastActivity < SESSION_TTL_MS) {
    existing.lastActivity = Date.now();
    return existing;
  }
  const session: Session = {
    cart: [],
    messages: [],
    lastActivity: Date.now(),
  };
  sessions.set(phoneNumber, session);
  return session;
}

export function clearSession(phoneNumber: string): void {
  sessions.delete(phoneNumber);
}
