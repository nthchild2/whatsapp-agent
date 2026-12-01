import { describe, it, expect } from "vitest";
import { normalizePhone, phoneKey } from "../src/phone.js";

describe("normalizePhone", () => {
  it("keeps only digits with country code", () => {
    expect(normalizePhone("+52 1 55 1234 5678")).toBe("5215512345678");
    expect(normalizePhone("52-55-1234-5678")).toBe("525512345678");
  });

  it("rejects numbers with fewer than 10 digits", () => {
    expect(() => normalizePhone("12345")).toThrow();
  });
});

describe("phoneKey", () => {
  it("treats Mexican mobile numbers with and without the extra 1 as the same", () => {
    expect(phoneKey("5215512345678")).toBe(phoneKey("525512345678"));
  });

  it("leaves other countries alone", () => {
    expect(phoneKey("14155238886")).toBe("14155238886");
  });
});
