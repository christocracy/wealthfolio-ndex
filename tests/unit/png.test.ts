import { describe, expect, it } from "vitest";
import { withoutPixels } from "../support/png";

const chunk = (kind: string, data: string) => {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  return Buffer.concat([size, Buffer.from(kind + data, "latin1"), Buffer.alloc(4)]);
};
const png = (...parts: Buffer[]) => Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), ...parts]);
const read = (bytes: Buffer) => withoutPixels("a.png", bytes).toString("latin1");

describe("withoutPixels", () => {
  it("leaves out the pixels only", () => {
    const text = read(png(chunk("IHDR", "head"), chunk("tEXt", "Title\0note"), chunk("IDAT", "pixels"), chunk("IDAT", "more"), chunk("IEND", ""), Buffer.from("after")));
    for (const kept of ["head", "note", "after"]) expect(text).toContain(kept);
    for (const gone of ["pixels", "more"]) expect(text).not.toContain(gone);
  });

  it("keeps what it cannot follow, and any other file", () => {
    const cut = png(chunk("IHDR", "head"), chunk("IDAT", "pixels").subarray(0, 12));
    expect(read(cut)).toBe(cut.toString("latin1"));
    const other = Buffer.from("IDAT in a text file");
    expect(withoutPixels("a.txt", other)).toBe(other);
  });

  it.each(["zTXt", "iTXt", "iCCP"])("refuses %s, which may be compressed", (kind) => {
    expect(() => read(png(chunk(kind, "x"), chunk("IEND", "")))).toThrow(/a\.png.*compressed/);
  });
});
