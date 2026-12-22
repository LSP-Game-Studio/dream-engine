// 主角的身法：走、跑、疾奔，还有轻功——三段跳、滑翔、蹬墙直上、沿墙横奔、翻檐上房、踏水。
// 只算位置和状态，不碰引擎、动作和按键（node 里能跑）；游戏照 mode 和 step() 返回的事件配动作、镜头、扬尘。
//
// 用法：
//   const me = new Lightness(world, { moves: { jumps: [6.4], rush: 7 }, wall: false, glide: false });   // 关掉几样，就是普通的跑跳
//   me.place(0, 0, 0, 0);
//   每帧：const beats = me.step(dt, { x, z, fast, jump, hold });  然后读 me.position、me.heading、me.mode
//
// 操作：跑着不停会变成疾奔；空中再按跳是二段、三段；下落时按住跳是滑翔；
// 半空里朝着墙就蹬着往上跑，斜着擦过去就沿墙横跑；在墙上按跳往外弹开；到了檐下自己翻上去。
import type { Collider } from './collide';

export type Mode = 'ground' | 'air' | 'glide' | 'wall' | 'side' | 'vault';
/** 这一步里发生的事（配动作、扬尘用） */
export type Beat = 'leap' | 'flip' | 'kick' | 'land' | 'wall' | 'vault' | 'splash';

export interface Drive {
  /** 想往哪走（世界方向，长度 0..1） */
  x: number;
  z: number;
  /** 按着跑 */
  fast: boolean;
  /** 跳：这一步刚按下 / 一直按着 */
  jump: boolean;
  hold: boolean;
}

/** 各样身法的数（米、秒）；new Lightness 时可以改其中几个 */
export interface Moves {
  radius: number;
  walk: number;
  run: number;
  rush: number;
  rushAfter: number;
  gravity: number;
  /** 能连跳几段就给几个 */
  jumps: readonly number[];
  leapRush: number;
  terminal: number;
  sink: number;
  glide: number;
  climb: number;
  climbFor: number;
  sideFor: number;
}
export const MOVES: Moves = {
  radius: 0.34,
  walk: 1.9,
  run: 5.2,
  /** 疾奔：跑够 rushAfter 秒以后提到这个速度 */
  rush: 9.5,
  rushAfter: 0.8,
  gravity: 16,
  /** 一、二、三段跳起来的速度；疾奔着起跳用 leapRush */
  jumps: [6.4, 8.2, 9.2],
  leapRush: 8,
  terminal: 26,
  /** 滑翔：下沉和前进的速度 */
  sink: 1.7,
  glide: 11,
  /** 蹬墙直上：起始速度、能撑多久 */
  climb: 8.4,
  climbFor: 1.35,
  sideFor: 1.7,
};
export interface LightnessOptions {
  /** 水面多高（踏水时脚踩在这儿） */
  water?: number;
  moves?: Partial<Moves>;
  /** 会不会这几样（缺省都会）：蹬墙和沿墙跑、滑翔、踏水 */
  wall?: boolean;
  glide?: boolean;
  skim?: boolean;
}

export class Lightness {
  readonly position: [number, number, number] = [0, 0, 0];
  readonly velocity: [number, number, number] = [0, 0, 0];
  mode: Mode = 'ground';
  heading = 0;
  /** 实际挪动的快慢（米/秒，水平） */
  speed = 0;
  /** 疾奔了几成 0..1 */
  rush = 0;
  /** 沿墙横跑时墙在哪边：1 右 -1 左 */
  wallSide = 1;
  /** 在当前状态里过了多久 */
  since = 0;
  /** 落地那一下有多重（米/秒） */
  impact = 0;
  /** 脚下是水面 */
  onWater = false;
  private jumped = 0;
  private ran = 0;
  /** 贴着的那面墙朝哪（墙外） */
  readonly normal: [number, number] = [0, 0];
  /** 离开墙以后过一会儿才能再贴上去 */
  private unstick = 0;
  private arc: { a: [number, number, number]; m: [number, number, number]; b: [number, number, number]; t: number; dur: number } | null = null;
  /** 最近站过的干地（踏水停下来时跳回去） */
  private dry: [number, number, number] = [0, 0, 0];

  readonly moves: Moves;
  private readonly water: number;
  private readonly can: { wall: boolean; glide: boolean; skim: boolean };

  constructor(
    private readonly world: Collider,
    o: LightnessOptions = {},
  ) {
    this.moves = { ...MOVES, ...o.moves };
    this.water = o.water ?? -1e9;
    this.can = { wall: o.wall !== false, glide: o.glide !== false, skim: o.skim !== false };
  }

  place(x: number, y: number, z: number, heading: number): void {
    this.position[0] = x;
    this.position[1] = y;
    this.position[2] = z;
    this.velocity.fill(0);
    this.heading = heading;
    this.dry = [x, y, z];
    this.jumped = this.ran = this.rush = this.speed = this.impact = this.unstick = 0;
    this.arc = null;
    this.to('ground');
  }

  private to(m: Mode): void {
    this.mode = m;
    this.since = 0;
  }
  private floor(x: number, z: number, y: number): number {
    const g = this.world.ground(x, z, y);
    return this.world.wet(x, z) ? Math.max(g, this.water) : g;
  }

  /** 从 (x, z) 往 (dx, dz) 找最靠外的一处能站的檐口或墙头：比现在高、又够得着 */
  private ledge(dx: number, dz: number): [number, number, number] | null {
    const [x, y, z] = this.position;
    for (let s = -3.4; s <= 2.2; s += 0.15) {
      const px = x + dx * s, pz = z + dz * s;
      const h = this.world.topAt(px, pz, y + 0.3, y + 6);
      if (h === null) continue;
      // 往里多站一点，脚别踩在檐口的边上
      for (const k of [0.6, 0.35, 0.1]) {
        const qx = px + dx * k, qz = pz + dz * k;
        const q = this.world.topAt(qx, qz, y + 0.3, y + 6.8);
        if (q !== null && Math.abs(q - h) < 1 && this.world.free(qx, qz, 0.12, q)) return [qx, q, qz];
      }
    }
    return null;
  }

  private vault(to: [number, number, number], dx: number, dz: number): void {
    const a: [number, number, number] = [...this.position];
    // 弧线：先往外让开檐口，再翻上去
    const back = Math.max(0.5, (a[0] - to[0]) * dx + (a[2] - to[2]) * dz + 1.1);
    this.arc = { a, m: [to[0] - dx * back, to[1] + 1.5, to[2] - dz * back], b: to, t: 0, dur: Math.min(0.75, 0.38 + (to[1] - a[1]) * 0.07) };
    this.to('vault');
  }

  step(dt: number, d: Drive): Beat[] {
    const beats: Beat[] = [];
    if (dt <= 0) return beats;
    // 掉帧的时候拆成小步
    if (dt > 1 / 45) {
      const n = Math.ceil(dt * 60);
      for (let i = 0; i < n; i++) beats.push(...this.step(dt / n, i ? { ...d, jump: false } : d));
      return beats;
    }
    const w = this.world, p = this.position, v = this.velocity, M = this.moves;
    this.since += dt;
    this.unstick = Math.max(0, this.unstick - dt);
    const len = Math.min(1, Math.hypot(d.x, d.z));
    const wx = len > 1e-3 ? d.x / Math.hypot(d.x, d.z) : 0, wz = len > 1e-3 ? d.z / Math.hypot(d.x, d.z) : 0;

    if (this.mode === 'vault' && this.arc) {
      const q = this.arc;
      q.t = Math.min(1, q.t + dt / q.dur);
      const t = q.t, u = 1 - t;
      for (let i = 0; i < 3; i++) p[i] = u * u * q.a[i]! + 2 * u * t * q.m[i]! + t * t * q.b[i]!;
      if (q.t >= 1) {
        this.arc = null;
        const dir = Math.hypot(q.b[0] - q.m[0], q.b[2] - q.m[2]) || 1;
        v[0] = ((q.b[0] - q.m[0]) / dir) * 3;
        v[2] = ((q.b[2] - q.m[2]) / dir) * 3;
        v[1] = 0;
        this.jumped = 0;
        this.impact = 4;
        this.to('ground');
        beats.push('land');
      }
      return beats;
    }

    // —— 蹬墙 ——
    if (this.mode === 'wall' || this.mode === 'side') {
      const [nx, nz] = this.normal;
      if (d.jump) {
        // 往外弹开
        v[0] = nx * 6.5 + (this.mode === 'side' ? v[0] * 0.7 : 0);
        v[2] = nz * 6.5 + (this.mode === 'side' ? v[2] * 0.7 : 0);
        v[1] = 8;
        this.jumped = 1;
        this.unstick = 0.3;
        this.heading = Math.atan2(v[0], v[2]);
        this.to('air');
        beats.push('kick');
        return beats;
      }
      if (this.mode === 'wall') {
        const k = this.since / M.climbFor;
        v[1] = M.climb * Math.max(0, 1 - k * k);
        const y1 = p[1] + v[1] * dt;
        const wall = w.ahead(p[0] - nx * 0.6, p[2] - nz * 0.6, y1);
        const lid = w.lid(p[0], p[2], p[1]);
        if (wall === null || lid < y1 + 1.9 || k >= 1) {
          const to = this.ledge(-nx, -nz);
          if (to) {
            this.vault(to, -nx, -nz);
            beats.push('vault');
          } else {
            v[0] = nx * 1.5;
            v[2] = nz * 1.5;
            v[1] = wall === null ? 4 : 0;
            if (wall === null) { v[0] = -nx * 3; v[2] = -nz * 3; }
            this.unstick = 0.5;
            this.to('air');
          }
          return beats;
        }
        p[1] = y1;
        this.heading = Math.atan2(-nx, -nz);
        this.speed = v[1];
        if (len < 0.1 && this.since > 0.15) {
          this.unstick = 0.4;
          this.to('air');
        }
        return beats;
      }
      // 横着跑：速度贴着墙，先往上飘一点再往下掉
      const s = Math.hypot(v[0], v[2]) || 1;
      const tx = -nz, tz = nx;
      const dir = v[0] * tx + v[2] * tz >= 0 ? 1 : -1;
      const sp = Math.max(7.5, Math.min(M.rush, s));
      v[0] = tx * dir * sp;
      v[2] = tz * dir * sp;
      v[1] = 2.6 - 4.4 * this.since;
      const [qx, qz] = w.move(p[0], p[2], v[0] * dt, v[2] * dt, M.radius, p[1], true, true);
      const went = Math.hypot(qx - p[0], qz - p[2]) / dt;
      p[0] = qx;
      p[2] = qz;
      p[1] += v[1] * dt;
      this.speed = went;
      this.heading = Math.atan2(v[0], v[2]);
      this.wallSide = dir;
      const still = w.ahead(p[0] - nx * 0.6, p[2] - nz * 0.6, p[1]) !== null;
      const g = this.floor(p[0], p[2], p[1]);
      if (p[1] <= g) this.touch(g, beats);
      else if (!still || went < sp * 0.4 || this.since > M.sideFor || len < 0.1) {
        this.unstick = 0.35;
        this.to('air');
      }
      return beats;
    }

    const flying = this.mode === 'air' || this.mode === 'glide';
    // —— 起跳、连跳、滑翔 ——
    if (d.jump) {
      if (!flying) {
        v[1] = this.rush > 0.5 ? M.leapRush : M.jumps[0]!;
        this.jumped = 1;
        this.to('air');
        beats.push('leap');
      } else if (this.jumped < M.jumps.length) {
        v[1] = M.jumps[this.jumped]!;
        this.jumped++;
        // 连跳带着往想去的方向送一把
        if (len > 0) {
          const k = Math.max(M.run, Math.hypot(v[0], v[2]));
          v[0] = wx * k;
          v[2] = wz * k;
        }
        this.to('air');
        beats.push('flip');
      }
    }
    const air = this.mode === 'air' || this.mode === 'glide';
    if (air) {
      const gliding = this.can.glide && d.hold && v[1] < -1 && !d.jump;
      if (gliding !== (this.mode === 'glide') && (gliding || !d.hold)) this.to(gliding ? 'glide' : 'air');
    }

    // —— 水平速度 ——
    const high = p[1] > 2.6 && !air && w.ground(p[0], p[2], p[1]) > 2.6; // 在屋顶、墙头上跑：立刻就是疾奔
    this.ran = d.fast && len > 0.5 && !air ? this.ran + dt * (high ? 3 : 1) : air ? this.ran : 0;
    const rushing = d.fast && len > 0.5 && this.ran > M.rushAfter;
    this.rush += ((rushing ? 1 : 0) - this.rush) * (1 - Math.exp(-dt * (rushing ? 3 : 6)));
    let top = len * (d.fast ? M.run + (M.rush - M.run) * this.rush : M.walk);
    let acc = top > 0 ? 7 : 10;
    if (this.mode === 'glide') {
      top = M.glide * Math.max(len, 0.55);
      acc = 1.7;
    } else if (air) {
      top = Math.max(top, len > 0 ? Math.min(M.rush, Math.hypot(v[0], v[2])) : 0);
      acc = len > 0 ? 3.2 : 0.8;
    }
    const gx = this.mode === 'glide' && len < 0.1 ? Math.sin(this.heading) : wx, gz = this.mode === 'glide' && len < 0.1 ? Math.cos(this.heading) : wz;
    const a = 1 - Math.exp(-dt * acc);
    v[0] += (gx * top - v[0]) * a;
    v[2] += (gz * top - v[2]) * a;
    if (top === 0 && !air && Math.hypot(v[0], v[2]) < 0.05) v[0] = v[2] = 0;
    // 踏水：疾奔着或者在半空才过得去
    const light = this.can.skim && (air || this.rush > 0.35 || this.onWater);
    const [nx, nz] = w.move(p[0], p[2], v[0] * dt, v[2] * dt, M.radius, p[1], air, light);
    const mx = (nx - p[0]) / dt, mz = (nz - p[2]) / dt;
    const moved = Math.hypot(mx, mz), want = Math.hypot(v[0], v[2]);
    this.speed += (moved - this.speed) * (1 - Math.exp(-dt * 14));
    if (this.speed < 0.02) this.speed = 0;
    p[0] = nx;
    p[2] = nz;
    if (moved < want * 0.98) {
      // 顶上了墙：半空里就贴上去
      const bx = mx - v[0], bz = mz - v[2], bl = Math.hypot(bx, bz);
      if (this.can.wall && air && this.unstick <= 0 && bl > 0.03 && len > 0.3 && this.since > 0.08 && -(bx * wx + bz * wz) > bl * 0.2) {
        const ux = bx / bl, uz = bz / bl;
        const h = w.ahead(nx - ux * 0.6, nz - uz * 0.6, p[1]);
        if (h !== null && h > p[1] + 0.5) {
          this.normal[0] = ux;
          this.normal[1] = uz;
          const into = -(wx * ux + wz * uz);
          const side = into < 0.72 && Math.hypot(mx, mz) > 3.2;
          this.to(side ? 'side' : 'wall');
          beats.push('wall');
          if (!side) v[0] = v[2] = 0;
          else {
            v[0] = mx;
            v[2] = mz;
          }
          return beats;
        }
      }
      v[0] = mx;
      v[2] = mz;
    }
    // —— 竖直 ——
    const g = this.floor(nx, nz, p[1]);
    if (this.mode === 'air' || this.mode === 'glide') {
      v[1] = this.mode === 'glide' ? v[1] + (-M.sink - v[1]) * (1 - Math.exp(-dt * 5)) : Math.max(-M.terminal, v[1] - M.gravity * dt);
      const lid = v[1] > 0 ? w.lid(nx, nz, p[1]) : 1e9;
      p[1] += v[1] * dt;
      if (p[1] + 1.8 > lid) {
        p[1] = Math.max(g, lid - 1.8);
        v[1] = 0;
      }
      if (v[1] <= 0 && p[1] <= g) this.touch(g, beats);
    } else if (g < p[1] - 0.8) {
      // 走出了墙头、檐口：掉下去（还能在半空里接着跳）
      this.jumped = Math.max(this.jumped, 1);
      v[1] = 0;
      this.to('air');
    } else p[1] += (g - p[1]) * (1 - Math.exp(-dt * (g > p[1] ? 22 : 12)));
    this.onWater = this.mode === 'ground' && w.wet(p[0], p[2]);
    if (this.mode === 'ground' && !this.onWater) this.dry = [p[0], p[1], p[2]];
    if (this.onWater && this.speed < 3 && this.since > 0.1) {
      // 踏水慢下来就站不住了：一个翻身退回最近的岸上
      const b = w.nearestFree(this.dry[0], this.dry[2], M.radius);
      const dx = b[0] - p[0], dz = b[1] - p[2], l = Math.hypot(dx, dz) || 1;
      const y = w.ground(b[0], b[1], this.dry[1]);
      this.arc = { a: [...p], m: [p[0] + dx * 0.5, Math.max(y, p[1]) + 2.5 + l * 0.12, p[2] + dz * 0.5], b: [b[0], y, b[1]], t: 0, dur: Math.min(1.6, 0.5 + l * 0.05) };
      this.heading = Math.atan2(dx, dz);
      this.to('vault');
      beats.push('splash', 'vault');
      return beats;
    }
    if (top > 0 && (len > 0 || this.mode === 'glide')) this.heading = turn(this.heading, Math.atan2(gx, gz), 1 - Math.exp(-dt * (this.mode === 'glide' ? 2.5 : 11)));
    return beats;
  }

  private touch(g: number, beats: Beat[]): void {
    this.impact = -this.velocity[1];
    this.position[1] = g;
    this.velocity[1] = 0;
    this.jumped = 0;
    this.to('ground');
    beats.push('land');
  }
}

function turn(a: number, b: number, k: number): number {
  const d = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  return a + d * k;
}
