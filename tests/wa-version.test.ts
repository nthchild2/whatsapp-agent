import { describe, it, expect } from "vitest";
import { pickWaVersion } from "../src/channel/baileys.js";

const ok = (n: number) => async () => ({ version: [2, 3000, n] as [number, number, number], isLatest: true });
const stale = async () => ({ version: [2, 3000, 1] as [number, number, number], isLatest: false });
const broken = async () => {
  throw new Error("sin red");
};

describe("pickWaVersion", () => {
  it("uses the first source that returns a current version", async () => {
    expect(await pickWaVersion([ok(111), ok(222)])).toEqual([2, 3000, 111]);
  });

  it("falls back to the next source when one fails or only has the bundled version", async () => {
    expect(await pickWaVersion([broken, stale, ok(333)])).toEqual([2, 3000, 333]);
  });

  it("returns undefined when no source works, so the library default is used", async () => {
    expect(await pickWaVersion([broken, stale])).toBeUndefined();
  });
});
