// 拿场做碰撞：球挤出石头、沿一条线找到表面。斜的、悬着的、洞顶都一样处理，不用给地形另做碰撞盒子。
import type { Field, V3 } from './field';

/** 朝外的方向（单位长）；e = 取差分的步长 */
export function fieldNormal(f: Field, x: number, y: number, z: number, e = 0.25, out: V3 = [0, 1, 0]): V3 {
  // 四面体四个角各取一次，比六次差分省
  const a = f.at(x + e, y - e, z - e), b = f.at(x - e, y - e, z + e), c = f.at(x - e, y + e, z - e), d = f.at(x + e, y + e, z + e);
  const nx = a - b - c + d, ny = -a - b + c + d, nz = -a + b - c + d, l = Math.sqrt(nx * nx + ny * ny + nz * nz);
  if (l < 1e-9) {
    out[0] = 0;
    out[1] = 1;
    out[2] = 0;
  } else {
    out[0] = nx / l;
    out[1] = ny / l;
    out[2] = nz / l;
  }
  return out;
}

/**
 * 半径 r 的球在 p：陷进石头就挤出来（改 p）。返回挤的方向（最后一次的外法线），没碰着是 null。
 * 一次最多挤几步，窄缝里挤不干净就停在缝中间
 */
export function pushOut(f: Field, p: V3, r: number, steps = 5): V3 | null {
  let hit: V3 | null = null;
  const n: V3 = [0, 1, 0];
  for (let i = 0; i < steps; i++) {
    const d = f.at(p[0], p[1], p[2]);
    if (d >= r * (f.steep ?? 1)) break;
    fieldNormal(f, p[0], p[1], p[2], 0.25, n);
    // 场不是准的距离：沿法线量一下实际变得多快，换成米
    const rate = Math.max(0.25, (f.at(p[0] + n[0] * 0.5, p[1] + n[1] * 0.5, p[2] + n[2] * 0.5) - d) * 2);
    const deep = r - d / rate;
    if (deep <= 1e-3) break;
    p[0] += n[0] * deep;
    p[1] += n[1] * deep;
    p[2] += n[2] * deep;
    hit = [n[0], n[1], n[2]];
  }
  return hit;
}

/** 从 o 沿单位方向 d 走，最远 max 米：碰到表面的距离，没碰到是 null。起点在石头里返回 0 */
export function march(f: Field, o: Readonly<V3>, d: Readonly<V3>, max: number, min = 0.05): number | null {
  const steep = f.steep ?? 1, jump = f.jump ?? 0;
  let t = 0;
  for (let i = 0; i < 400 && t < max; i++) {
    const v = f.at(o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t);
    if (v <= 0) {
      if (t === 0) return 0;
      // 上一步跨进去了：二分收紧
      let lo = Math.max(0, t - Math.max(min, 1)), hi = t;
      for (let k = 0; k < 10; k++) {
        const m = (lo + hi) / 2;
        if (f.at(o[0] + d[0] * m, o[1] + d[1] * m, o[2] + d[2] * m) <= 0) hi = m;
        else lo = m;
      }
      return hi;
    }
    // 会突然错开的那一段（jump 以内）一米一米地挪
    t += Math.max(min, v > jump + steep ? (v - jump) / steep : Math.min(v / steep, jump > 0 ? 1 : Infinity));
  }
  return null;
}
