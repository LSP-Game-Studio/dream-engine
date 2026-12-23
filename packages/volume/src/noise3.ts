// 三维梯度噪声（-1..1），给种子就能重现。地形的场一个点要取好几次，写得直白是为了快。
export type Noise3 = (x: number, y: number, z: number) => number;

const G = new Int8Array([1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0, 1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1, 0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 1, 1, 0, 0, -1, 1, -1, 1, 0, 0, -1, -1]);

export function makeNoise3(seed: number): Noise3 {
  const perm = new Uint8Array(256);
  for (let i = 0; i < 256; i++) perm[i] = i;
  let s = seed >>> 0 || 1;
  for (let i = 255; i > 0; i--) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const j = Math.floor((s / 4294967296) * (i + 1)), t = perm[i]!;
    perm[i] = perm[j]!;
    perm[j] = t;
  }
  const P = new Uint8Array(512), H = new Uint8Array(512);
  for (let i = 0; i < 512; i++) {
    P[i] = perm[i & 255]!;
    H[i] = (P[i]! & 15) * 3;
  }
  return (x, y, z) => {
    const xf = Math.floor(x), yf = Math.floor(y), zf = Math.floor(z);
    const X = xf & 255, Y = yf & 255, Z = zf & 255;
    const a = x - xf, b = y - yf, c = z - zf, a1 = a - 1, b1 = b - 1, c1 = c - 1;
    const u = a * a * a * (a * (a * 6 - 15) + 10), v = b * b * b * (b * (b * 6 - 15) + 10), w = c * c * c * (c * (c * 6 - 15) + 10);
    const A = P[X]! + Y, B = P[X + 1]! + Y;
    const AA = P[A & 511]! + Z, AB = P[(A + 1) & 511]! + Z, BA = P[B & 511]! + Z, BB = P[(B + 1) & 511]! + Z;
    let h = H[AA]!;
    const n000 = G[h]! * a + G[h + 1]! * b + G[h + 2]! * c;
    h = H[BA]!;
    const n100 = G[h]! * a1 + G[h + 1]! * b + G[h + 2]! * c;
    h = H[AB]!;
    const n010 = G[h]! * a + G[h + 1]! * b1 + G[h + 2]! * c;
    h = H[BB]!;
    const n110 = G[h]! * a1 + G[h + 1]! * b1 + G[h + 2]! * c;
    h = H[AA + 1]!;
    const n001 = G[h]! * a + G[h + 1]! * b + G[h + 2]! * c1;
    h = H[BA + 1]!;
    const n101 = G[h]! * a1 + G[h + 1]! * b + G[h + 2]! * c1;
    h = H[AB + 1]!;
    const n011 = G[h]! * a + G[h + 1]! * b1 + G[h + 2]! * c1;
    h = H[BB + 1]!;
    const n111 = G[h]! * a1 + G[h + 1]! * b1 + G[h + 2]! * c1;
    const x00 = n000 + u * (n100 - n000), x10 = n010 + u * (n110 - n010), x01 = n001 + u * (n101 - n001), x11 = n011 + u * (n111 - n011);
    const y0 = x00 + v * (x10 - x00), y1 = x01 + v * (x11 - x01);
    return y0 + w * (y1 - y0);
  };
}
