import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { openDb, type Db } from "../src/db.js";
import { Outbox } from "../src/outbox.js";
import { createHttpApp } from "../src/http.js";

const TOKEN = "t".repeat(40);
const MAXI = { name: "Maxi", phone: "5215511111111", jid: "5215511111111@s.whatsapp.net" };

let db: Db;
let server: Server;
let base: string;
const queued = () => db.outbox.pending().map((i) => ({ jid: i.jid, text: i.text }));

const send = (body: unknown, token: string | null = TOKEN) =>
  fetch(`${base}/send`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });

beforeEach(async () => {
  db = openDb(":memory:");
  db.contacts.add(MAXI);
  const outbox = new Outbox(db, { sendText: () => Promise.reject(new Error("offline")), setTyping: async () => {} }, {
    sleep: async () => {},
  });
  const app = createHttpApp({ db, outbox, sendToken: TOKEN, status: () => "connected" });
  server = await new Promise<Server>((r) => {
    const s = app.listen(0, () => r(s));
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => new Promise<void>((r) => server.close(() => r())));

describe("POST /send", () => {
  it("rejects a missing token", async () => {
    expect((await send({ to: "Maxi", messages: ["a"] }, null)).status).toBe(401);
  });

  it("rejects a wrong token", async () => {
    expect((await send({ to: "Maxi", messages: ["a"] }, "x".repeat(40))).status).toBe(401);
  });

  it("rejects an unknown recipient", async () => {
    expect((await send({ to: "Pedro", messages: ["a"] })).status).toBe(400);
  });

  it("rejects an ambiguous recipient", async () => {
    db.contacts.add({ name: "Maximiliano", phone: "5215522222222", jid: "5215522222222@s.whatsapp.net" });
    expect((await send({ to: "max", messages: ["a"] })).status).toBe(400);
  });

  it("rejects an empty message list", async () => {
    expect((await send({ to: "Maxi", messages: [] })).status).toBe(400);
    expect((await send({ to: "Maxi", messages: ["ok", "  "] })).status).toBe(400);
  });

  it("queues the messages verbatim, in order, and stores them as a report", async () => {
    const res = await send({ to: "+52 1 55 1111 1111", messages: ["intro", "depto 1", "depto 2"] });
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ id: 1 });
    expect(queued()).toEqual([
      { jid: MAXI.jid, text: "intro" },
      { jid: MAXI.jid, text: "depto 1" },
      { jid: MAXI.jid, text: "depto 2" },
    ]);
    expect(db.reports.since(MAXI.jid, "2000-01-01T00:00:00Z")).toHaveLength(1);
  });
});

describe("GET /health", () => {
  it("reports the WhatsApp status", async () => {
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ whatsapp: "connected" });
  });
});
