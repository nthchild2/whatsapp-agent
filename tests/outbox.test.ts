import { describe, it, expect, beforeEach } from "vitest";
import { openDb, type Db } from "../src/db.js";
import { Outbox, type SendPort } from "../src/outbox.js";

const JID = "5215511111111@s.whatsapp.net";

function fakePort(opts: { failFirst?: boolean } = {}) {
  const log: string[] = [];
  let fail = opts.failFirst ?? false;
  const port: SendPort = {
    async sendText(jid, text) {
      if (fail) {
        fail = false;
        throw new Error("offline");
      }
      log.push(`send:${text}`);
    },
    async setTyping() {
      log.push("typing");
    },
  };
  return { port, log };
}

let db: Db;
let sleeps: number[];
const sleep = async (ms: number) => {
  sleeps.push(ms);
};

beforeEach(() => {
  db = openDb(":memory:");
  sleeps = [];
});

describe("Outbox", () => {
  it("sends in order, typing before each, pausing 2–5 s", async () => {
    const { port, log } = fakePort();
    const randoms = [0, 1, 0.5];
    const ob = new Outbox(db, port, { sleep, random: () => randoms.shift()! });
    ob.send(JID, "uno", "send");
    ob.send(JID, "dos", "send");
    ob.send(JID, "tres", "send");
    await ob.drain();
    expect(log).toEqual(["typing", "send:uno", "typing", "send:dos", "typing", "send:tres"]);
    expect(sleeps).toEqual([2000, 5000, 3500]);
  });

  it("records each sent message in the conversation history", async () => {
    const { port } = fakePort();
    const ob = new Outbox(db, port, { sleep, random: () => 0 });
    ob.send(JID, "hola", "owner");
    await ob.drain();
    expect(db.messages.recent(JID, 5)).toMatchObject([{ role: "assistant", text: "hola", source: "owner" }]);
  });

  it("after a restart, sends only what was still pending", async () => {
    db.outbox.enqueue(JID, "uno");
    db.outbox.enqueue(JID, "dos");
    db.outbox.enqueue(JID, "tres");
    db.outbox.markSent(db.outbox.pending()[0].id);
    const { port, log } = fakePort();
    const ob = new Outbox(db, port, { sleep, random: () => 0 });
    await ob.drain();
    expect(log.filter((l) => l.startsWith("send:"))).toEqual(["send:dos", "send:tres"]);
  });

  it("keeps a failed message pending and retries it on the next drain", async () => {
    const { port, log } = fakePort({ failFirst: true });
    const ob = new Outbox(db, port, { sleep, random: () => 0 });
    ob.send(JID, "uno", "chat");
    await ob.drain();
    expect(db.outbox.pending()).toHaveLength(1);
    await ob.drain();
    expect(db.outbox.pending()).toHaveLength(0);
    expect(log).toContain("send:uno");
  });
});
