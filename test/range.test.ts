import { describe, expect, it } from "vitest";
import { parseRange } from "../src/range.ts";

describe("parseRange", () => {
  it.each([
    ["bytes=0-", { offset: 0, length: 1000 }],
    ["bytes=200-299", { offset: 200, length: 100 }],
    ["bytes=999-999", { offset: 999, length: 1 }],
    ["bytes=900-5000", { offset: 900, length: 100 }],
    ["bytes=-100", { offset: 900, length: 100 }],
    ["bytes=-5000", { offset: 0, length: 1000 }],
    ["Bytes=0-0", { offset: 0, length: 1 }],
  ])("%s", (header, expected) => {
    expect(parseRange(header, 1000)).toEqual(expected);
  });

  it.each(["bytes=1000-", "bytes=5000-6000", "bytes=-0"])("%s is outside the file", (header) => {
    expect(parseRange(header, 1000)).toBe("outside");
  });

  it.each([undefined, "", "bytes=-", "bytes=300-200", "bytes=0-1,5-6", "items=0-5", "bytes=a-b"])("%s means the whole file", (header) => {
    expect(parseRange(header, 1000)).toBeNull();
  });
});
