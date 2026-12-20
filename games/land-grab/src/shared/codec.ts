// Compact encodings for the owner grid, shared by the server and clients.

/** Run-length encode a grid as [value, count, value, count, …]. */
export function rleEncode(cells: ArrayLike<number>): number[] {
  const out: number[] = [];
  let i = 0;
  while (i < cells.length) {
    const v = cells[i];
    let j = i + 1;
    while (j < cells.length && cells[j] === v) j++;
    out.push(v, j - i);
    i = j;
  }
  return out;
}

/** Decode `rleEncode` output into `out`. Returns false if the data doesn't fit exactly. */
export function rleDecode(rle: readonly number[], out: Uint8Array): boolean {
  let at = 0;
  for (let i = 0; i + 1 < rle.length; i += 2) {
    const v = rle[i];
    const n = rle[i + 1];
    if (!Number.isInteger(n) || n < 1 || at + n > out.length) return false;
    out.fill(v, at, at + n);
    at += n;
  }
  return at === out.length && rle.length % 2 === 0;
}

/** 32-bit FNV-1a over a byte array. */
export function fnv1a(bytes: Uint8Array): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
