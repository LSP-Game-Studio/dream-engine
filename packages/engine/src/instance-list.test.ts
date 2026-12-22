import { describe, expect, it } from 'vitest';

import type { Instance } from './instance';
import { CASTS, GROUP_BITS, InstanceList, PLAIN, SEEN } from './instance-list';

const make = (slot: number): Instance => ({ at: -1, slot, visible: slot % 3 !== 0, castShadow: slot % 2 === 0, plain: slot % 5 !== 0, kind: { key: `${slot}` } }) as unknown as Instance;
describe('实例名册', () => {
  it('随便加、随便拿掉、随便改，小数组里的那一份都和对象一致', () => {
    const list = new InstanceList(), all: Instance[] = [];
    let sd = 5;
    const rnd = (): number => ((sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0) / 4294967296);
    for (let step = 0; step < 4000; step++) {
      const k = rnd();
      if (k < 0.55 || all.length === 0) {
        const i = make(step);
        all.push(i);
        list.add(i);
      } else if (k < 0.85) list.remove(all.splice(Math.floor(rnd() * all.length), 1)[0]!);
      else {
        const i = all[Math.floor(rnd() * all.length)]! as { visible: boolean };
        i.visible = !i.visible;
        list.mark(i as unknown as Instance);
      }
    }
    expect(list.length).toBe(all.length);
    expect(new Set(list.items)).toEqual(new Set(all));
    list.items.forEach((i, at) => {
      expect(i.at).toBe(at);
      expect(list.slots[at]).toBe(i.slot);
      expect(list.flags[at]).toBe((i.visible ? SEEN : 0) | (i.castShadow ? CASTS : 0) | (i.plain ? PLAIN : 0));
      expect(list.kinds[at]).toBe(i.kind);
    });
  });
  it('整组的大球包得住组里每一个要画的，动了、藏了、换了位置以后还是', () => {
    const list = new InstanceList(), spheres = new Float32Array(3000 * 4), all: Instance[] = [];
    let sd = 9;
    const rnd = (): number => ((sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0) / 4294967296);
    const throwIn = (slot: number): void => spheres.set([rnd() * 900 - 450, rnd() * 80, rnd() * 900 - 450, 0.1 + rnd() * 9], slot * 4);
    for (let i = 0; i < 700; i++) {
      throwIn(i);
      all.push(make(i));
      list.add(all[i]!);
    }
    for (let round = 0; round < 60; round++) {
      for (let k = 0; k < 12; k++) {
        const i = all[Math.floor(rnd() * all.length)]!;
        if (i.at < 0) list.add(i);
        else if (rnd() < 0.3) list.remove(i);
        else if (rnd() < 0.5) { (i as { visible: boolean }).visible = !i.visible; list.mark(i); }
        else { throwIn(i.slot); list.moved(i.at); }
      }
      list.refresh(spheres);
      list.items.forEach((i, at) => {
        if (!i.visible) return;
        const g = at >> GROUP_BITS, q = i.slot * 4;
        const d = Math.hypot(spheres[q]! - list.bounds[g * 4]!, spheres[q + 1]! - list.bounds[g * 4 + 1]!, spheres[q + 2]! - list.bounds[g * 4 + 2]!);
        expect(d + spheres[q + 3]!).toBeLessThanOrEqual(list.bounds[g * 4 + 3]! + 1e-3);
        expect(list.groupFlags[g]! & list.flags[at]!).toBe(list.flags[at]!);
      });
    }
  });
  it('拿掉两次、拿掉没加过的，什么都不发生', () => {
    const list = new InstanceList(), a = make(1), b = make(2);
    list.add(a);
    list.remove(b);
    list.remove(a);
    list.remove(a);
    expect(list.length).toBe(0);
    expect(a.at).toBe(-1);
  });
});
