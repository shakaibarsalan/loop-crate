export interface ByteRange {
  offset: number;
  length: number;
}

/**
 * Reads a `Range` header for a file of `size` bytes.
 *
 * Returns null when the whole file should be sent: there is no header, it asks for several ranges at
 * once, or it makes no sense (the HTTP standard says to ignore those). "outside" means 416.
 */
export function parseRange(header: string | undefined, size: number): ByteRange | "outside" | null {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header?.trim() ?? "");
  if (!match) return null;
  const [, from, to] = match as unknown as [string, string, string];

  if (from === "") {
    if (to === "") return null;
    // "-500" is the last 500 bytes, or everything when the file is smaller.
    const length = Math.min(Number(to), size);
    return length === 0 ? "outside" : { offset: size - length, length };
  }

  const first = Number(from);
  const last = to === "" ? size - 1 : Math.min(Number(to), size - 1);
  if (to !== "" && Number(to) < first) return null;
  if (first >= size) return "outside";
  return { offset: first, length: last - first + 1 };
}
