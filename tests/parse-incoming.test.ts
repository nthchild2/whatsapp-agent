import { describe, it, expect } from "vitest";
import type { WAMessage } from "baileys";
import { parseIncoming } from "../src/channel/baileys.js";

const PN = "5215511111111@s.whatsapp.net";
const msg = (key: Record<string, unknown>, message: Record<string, unknown> | null) =>
  ({ key: { remoteJid: PN, fromMe: false, id: "X", ...key }, message }) as unknown as WAMessage;

describe("parseIncoming", () => {
  it("reads a plain text message", () => {
    expect(parseIncoming(msg({}, { conversation: "hola" }))).toEqual({
      jid: PN,
      phone: "5215511111111",
      kind: "text",
      text: "hola",
    });
  });

  it("reads extended text", () => {
    expect(parseIncoming(msg({}, { extendedTextMessage: { text: "link https://x" } }))?.text).toBe("link https://x");
  });

  it("marks media as other", () => {
    expect(parseIncoming(msg({}, { imageMessage: { caption: "foto" } }))).toMatchObject({ kind: "other" });
  });

  it("ignores reactions and protocol messages", () => {
    expect(parseIncoming(msg({}, { reactionMessage: { text: "👍" } }))).toBeNull();
    expect(parseIncoming(msg({}, { protocolMessage: { type: 0 } }))).toBeNull();
  });

  it("ignores own, group and status messages", () => {
    expect(parseIncoming(msg({ fromMe: true }, { conversation: "x" }))).toBeNull();
    expect(parseIncoming(msg({ remoteJid: "123@g.us" }, { conversation: "x" }))).toBeNull();
    expect(parseIncoming(msg({ remoteJid: "status@broadcast" }, { conversation: "x" }))).toBeNull();
    expect(parseIncoming(msg({}, null))).toBeNull();
  });

  it("uses the phone-number JID when the sender comes as a LID", () => {
    const m = msg({ remoteJid: "99887766@lid", remoteJidAlt: PN }, { conversation: "hola" });
    expect(parseIncoming(m)).toMatchObject({ jid: PN, phone: "5215511111111" });
  });

  it("drops a LID sender with no phone number attached", () => {
    expect(parseIncoming(msg({ remoteJid: "99887766@lid" }, { conversation: "hola" }))).toBeNull();
  });
});
