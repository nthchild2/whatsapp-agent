import { describe, it, expect } from "vitest";
import { loadConfig } from "../src/config.js";

const TOKEN = "x".repeat(32);
const base = {
  OWNER_PHONE: "+52 1 55 1234 5678",
  SEND_TOKEN: TOKEN,
  AI_API_KEY: "key",
  AI_MODEL: "gemini-flash",
};

describe("loadConfig", () => {
  it("names every missing required variable", () => {
    expect(() => loadConfig({})).toThrow(/OWNER_PHONE.*SEND_TOKEN.*AI_API_KEY.*AI_MODEL/s);
  });

  it("applies defaults when only required vars are set", () => {
    const c = loadConfig(base);
    expect(c.port).toBe(3001);
    expect(c.historyLimit).toBe(40);
    expect(c.dataDir).toBe("./data");
    expect(c.ai.baseUrl).toBe("https://generativelanguage.googleapis.com/v1beta/openai/");
    expect(c.timezone).toBe("America/Mexico_City");
    expect(c.ownerPhone).toBe("5215512345678");
  });

  it("rejects a SEND_TOKEN shorter than 32 characters", () => {
    expect(() => loadConfig({ ...base, SEND_TOKEN: "short" })).toThrow(/SEND_TOKEN/);
  });

  it("reads overrides", () => {
    const c = loadConfig({ ...base, PORT: "8080", HISTORY_LIMIT: "10", DATA_DIR: "/var/lib/x", AI_BASE_URL: "http://x/v1" });
    expect(c.port).toBe(8080);
    expect(c.historyLimit).toBe(10);
    expect(c.dataDir).toBe("/var/lib/x");
    expect(c.ai.baseUrl).toBe("http://x/v1");
  });
});
