const SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");

/**
 * A PNG without its compressed pixels, in which short tickers turn up by chance. Everything
 * else stays, also what follows the picture. Any other file comes back unchanged.
 */
export function withoutPixels(name: string, bytes: Buffer): Buffer {
  if (!bytes.subarray(0, 8).equals(SIGNATURE)) return bytes;
  const kept = [bytes.subarray(0, 8)];
  let at = 8;
  for (let kind = ""; kind !== "IEND" && at + 12 <= bytes.length;) {
    const end = at + 12 + bytes.readUInt32BE(at);
    if (end > bytes.length) break;
    kind = bytes.toString("latin1", at + 4, at + 8);
    // Nobody can read these as they are, so a picture that has them is refused.
    if (["zTXt", "iTXt", "iCCP"].includes(kind)) throw new Error(`${name} holds text that may be compressed (${kind}). Save it without.`);
    if (kind !== "IDAT") kept.push(bytes.subarray(at, end));
    at = end;
  }
  return Buffer.concat([...kept, bytes.subarray(at)]);
}
