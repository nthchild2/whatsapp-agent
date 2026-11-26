import { describe, it, expect, beforeEach } from "vitest";
import type { ChatCompletionMessage, ChatCompletionMessageParam, ChatCompletionTool } from "openai/resources/chat/completions.js";
import { openDb, type Db } from "../src/db.js";
import { Outbox } from "../src/outbox.js";
import { createRouter } from "../src/router.js";
import type { ChatFn } from "../src/agent/llm.js";

const OWNER_PHONE = "5215500000000";
const OWNER = `${OWNER_PHONE}@s.whatsapp.net`;
const MAXI = { name: "Maxi", phone: "5215511111111", jid: "5215511111111@s.whatsapp.net" };

let db: Db;
let calls: { system: string; tools: string[]; messages: ChatCompletionMessageParam[] }[];
let route: ReturnType<typeof createRouter>;
const queued = () => db.outbox.pending().map((i) => ({ jid: i.jid, text: i.text }));

const chat: ChatFn = async (messages, tools: ChatCompletionTool[]) => {
  calls.push({ system: String(messages[0].content), tools: tools.map((t) => t.function.name), messages: [...messages] });
  return { role: "assistant", content: `respuesta ${calls.length}`, refusal: null } as ChatCompletionMessage;
};

beforeEach(() => {
  db = openDb(":memory:");
  calls = [];
  const outbox = new Outbox(db, { sendText: () => Promise.reject(new Error("offline")), setTyping: async () => {} }, {
    sleep: async () => {},
  });
  route = createRouter({
    db,
    outbox,
    chat,
    channel: { resolveJid: async () => null },
    ownerPhone: OWNER_PHONE,
    ownerJid: OWNER,
    historyLimit: 40,
    now: () => new Date("2026-11-26T20:00:00Z"),
  });
});

describe("router", () => {
  it("ignores unknown numbers without calling the model", async () => {
    await route({ jid: "5219999999999@s.whatsapp.net", phone: "5219999999999", kind: "text", text: "hola" });
    expect(calls).toHaveLength(0);
    expect(queued()).toEqual([]);
  });

  it("gives the owner the admin tools and replies to him", async () => {
    await route({ jid: OWNER, phone: OWNER_PHONE, kind: "text", text: "hola" });
    expect(calls[0].tools).toContain("enviar_mensaje");
    expect(queued()).toEqual([{ jid: OWNER, text: "respuesta 1" }]);
  });

  it("recognizes the owner even when his number arrives without the Mexican extra 1", async () => {
    await route({ jid: "525500000000@s.whatsapp.net", phone: "525500000000", kind: "text", text: "hola" });
    expect(calls[0].tools).toContain("enviar_mensaje");
  });

  it("gives contacts only the contact tools", async () => {
    db.contacts.add(MAXI);
    await route({ jid: MAXI.jid, phone: MAXI.phone, kind: "text", text: "hola" });
    expect(calls[0].tools).toEqual(["pasar_al_dueno"]);
  });

  it("treats the owner as owner even if he is also a contact", async () => {
    db.contacts.add({ name: "Yo", phone: OWNER_PHONE, jid: OWNER });
    await route({ jid: OWNER, phone: OWNER_PHONE, kind: "text", text: "hola" });
    expect(calls[0].tools).toContain("enviar_mensaje");
  });

  it("answers media with a fixed line and no model call", async () => {
    db.contacts.add(MAXI);
    await route({ jid: MAXI.jid, phone: MAXI.phone, kind: "other" });
    expect(calls).toHaveLength(0);
    expect(queued()).toEqual([{ jid: MAXI.jid, text: "Por ahora solo leo texto." }]);
  });

  it("includes the contact's reports from the last 7 days only", async () => {
    db.contacts.add(MAXI);
    const now = new Date("2026-11-26T20:00:00Z").getTime();
    db.reports.add(MAXI.jid, ["Depto viejo en Narvarte"], new Date(now - 8 * 86400_000));
    db.reports.add(MAXI.jid, ["Depto en Roma Norte, acepta perros"], new Date(now - 2 * 86400_000));
    await route({ jid: MAXI.jid, phone: MAXI.phone, kind: "text", text: "¿el de Roma acepta perros?" });
    expect(calls[0].system).toContain("Roma Norte, acepta perros");
    expect(calls[0].system).not.toContain("Narvarte");
  });

  it("handles one message at a time per person so history stays in order", async () => {
    await Promise.all([
      route({ jid: OWNER, phone: OWNER_PHONE, kind: "text", text: "uno" }),
      route({ jid: OWNER, phone: OWNER_PHONE, kind: "text", text: "dos" }),
    ]);
    const second = calls[1].messages.map((m) => m.content);
    expect(second.slice(1)).toEqual(["uno", "respuesta 1", "dos"]);
  });
});
