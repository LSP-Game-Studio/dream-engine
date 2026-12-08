import { describe, expect, it, vi } from 'vitest';
import { ATLAS_COLUMNS, FLOAT_TEXT_DRAG, FloatTextSystem, GLYPH_CELL, atlasLayout, type GlyphRasterizer } from './floattext';
import { TEXT_INSTANCE_FLOATS } from './shaders';

/** 假的栅格化：不画像素，每个字的步进固定半个 em（"宽"字给一个 em） */
function fakeRasterizer(log: { chars: string[]; font: string }[] = []): GlyphRasterizer {
  return (chars, font, layout) => {
    log.push({ chars: [...chars], font });
    return {
      pixels: new Uint8Array(layout.width * layout.height * 4),
      advances: chars.map((c) => (c === '宽' ? GLYPH_CELL.em : GLYPH_CELL.em / 2)),
    };
  };
}

const WHITE: [number, number, number] = [1, 1, 1];
const spawnOf = (text: string, extra: Partial<Parameters<FloatTextSystem['spawn']>[0]> = {}): Parameters<FloatTextSystem['spawn']>[0] => ({
  text,
  position: [1, 2, 3],
  color: WHITE,
  size: 0.02,
  style: 'normal',
  life: 1,
  velocity: [0, 0.1],
  ...extra,
});

describe('atlasLayout', () => {
  it('一行固定 ATLAS_COLUMNS 个，行数按字数长；空图集也有一行', () => {
    expect(atlasLayout(0).rows).toBe(1);
    expect(atlasLayout(ATLAS_COLUMNS).rows).toBe(1);
    const l = atlasLayout(ATLAS_COLUMNS + 1);
    expect(l.rows).toBe(2);
    expect(l.width).toBe(ATLAS_COLUMNS * GLYPH_CELL.cellW);
    expect(l.height).toBe(2 * GLYPH_CELL.cellH);
  });

  it('格子放得下一个 em 的字加两边的留白，基线在格子里', () => {
    expect(GLYPH_CELL.cellW).toBeGreaterThanOrEqual(GLYPH_CELL.em + 2 * GLYPH_CELL.pad);
    expect(GLYPH_CELL.cellH).toBeGreaterThanOrEqual(GLYPH_CELL.em + 2 * GLYPH_CELL.pad);
    expect(GLYPH_CELL.baseline).toBeGreaterThan(GLYPH_CELL.pad);
    expect(GLYPH_CELL.baseline).toBeLessThan(GLYPH_CELL.cellH - GLYPH_CELL.pad);
  });
});

describe('FloatTextSystem', () => {
  it('setGlyphs 取并集：重复的字不重画，新字追加在后面（已有的字不挪格子）', async () => {
    const log: { chars: string[]; font: string }[] = [];
    const sys = new FloatTextSystem(fakeRasterizer(log));
    expect(sys.atlas).toBeNull();
    await sys.setGlyphs('0123');
    expect(sys.atlasVersion).toBe(1);
    await sys.setGlyphs('3210 ');
    expect(sys.atlasVersion).toBe(1);
    await sys.setGlyphs('1暴');
    expect(sys.atlasVersion).toBe(2);
    expect(log.map((l) => l.chars.join(''))).toEqual(['0123', '0123暴']);
    expect(sys.has('暴')).toBe(true);
    expect(sys.has(' ')).toBe(true);
    expect(sys.has('闪')).toBe(false);
    expect(sys.atlas?.width).toBe(ATLAS_COLUMNS * GLYPH_CELL.cellW);
  });

  it('setFont 把字体名原样交给栅格化，并重画已登记的字', async () => {
    const log: { chars: string[]; font: string }[] = [];
    const sys = new FloatTextSystem(fakeRasterizer(log));
    await sys.setFont('"Source Han Serif CN", serif');
    expect(log.length).toBe(0);
    await sys.setGlyphs('01');
    await sys.setFont('"Source Han Serif CN", serif');
    await sys.setFont('sans-serif');
    expect(log.map((l) => l.font)).toEqual(['"Source Han Serif CN", serif', 'sans-serif']);
    expect(sys.font).toBe('sans-serif');
    expect(sys.atlasVersion).toBe(2);
  });

  it('spawn：一个字一个实例，整行以锚点为中心；格子坐标按图集里的行列', async () => {
    const sys = new FloatTextSystem(fakeRasterizer());
    await sys.setGlyphs('0123456789暴宽');
    sys.spawn(spawnOf('12', { size: 0.03, life: 0.9, velocity: [0.01, 0.12], color: [0.2, 0.4, 0.6] }));
    const { data, count, dirty } = sys.build();
    expect(count).toBe(2);
    expect(dirty).toBe(true);
    const { em, pad, cellW, cellH, baseline } = GLYPH_CELL;
    // 两个字各宽 0.5 em，中间一个字间距 0.03：整行宽 1.03，起笔在 −0.515
    const g0 = Array.from(data.subarray(0, TEXT_INSTANCE_FLOATS));
    expect(g0.slice(0, 4)).toEqual([1, 2, 3, 0]);
    expect(g0[4]).toBeCloseTo(0.01, 6);
    expect(g0[5]).toBeCloseTo(0.12, 6);
    expect(g0[6]).toBeCloseTo(0.9, 6);
    expect(g0[7]).toBeCloseTo(0.03, 6);
    expect(g0[8]).toBeCloseTo(-0.515 - pad / em, 5);
    expect(g0[9]).toBeCloseTo(-(cellH - baseline) / em, 5);
    expect(g0[10]).toBeCloseTo(cellW / em, 5);
    expect(g0[11]).toBeCloseTo(cellH / em, 5);
    // '1' 在第 1 格
    expect(g0.slice(12, 16)).toEqual([cellW, 0, 2 * cellW, cellH]);
    expect(g0[16]).toBeCloseTo(0.2, 6);
    expect(g0[19]).toBe(0);
    const g1 = Array.from(data.subarray(TEXT_INSTANCE_FLOATS, 2 * TEXT_INSTANCE_FLOATS));
    expect(g1[8]).toBeCloseTo(-0.515 + 0.53 - pad / em, 5);
    expect(g1.slice(12, 16)).toEqual([2 * cellW, 0, 3 * cellW, cellH]);
    // 整行左右对称：第一个字的左边缘和最后一个字的右边缘到中心一样远
    const left = g0[8]! + pad / em;
    const right = g1[8]! + pad / em + 0.5;
    expect(left).toBeCloseTo(-right, 5);
  });

  it('第二行的字（第 12 个）：格子在图集第二行；会心样式写 1', async () => {
    const sys = new FloatTextSystem(fakeRasterizer());
    await sys.setGlyphs('0123456789暴宽');
    sys.spawn(spawnOf('宽', { style: 'crit' }));
    const { data } = sys.build();
    expect(Array.from(data.subarray(12, 16))).toEqual([0, GLYPH_CELL.cellH, GLYPH_CELL.cellW, 2 * GLYPH_CELL.cellH]);
    expect(data[19]).toBe(1);
    // 一个 em 宽的字：左边缘在 −0.5
    expect(data[8]! + GLYPH_CELL.pad / GLYPH_CELL.em).toBeCloseTo(-0.5, 5);
  });

  it('空格占位不出实例；没登记的字跳过并只警告一次；全是没登记的字就什么都不放', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const sys = new FloatTextSystem(fakeRasterizer());
    await sys.setGlyphs('暴12');
    sys.spawn(spawnOf('暴 1x2x'));
    expect(sys.count).toBe(3);
    expect(warn).toHaveBeenCalledTimes(1);
    const { data } = sys.build();
    // 暴(0.5) + 间距 + 空格(0.3) + 1 + 间距 + 2：'1' 的笔位比 '暴' 靠右 0.5 + 0.03 + 0.3
    expect(data[TEXT_INSTANCE_FLOATS + 8]! - data[8]!).toBeCloseTo(0.83, 5);
    expect(sys.measure('暴 12')).toBeCloseTo(0.3 + 3 * 0.53, 5);
    sys.spawn(spawnOf('xyz'));
    expect(sys.count).toBe(3);
    warn.mockRestore();
  });

  it('到寿命的字清掉，剩下的保持先后顺序（后放的画在上面）', async () => {
    const sys = new FloatTextSystem(fakeRasterizer());
    await sys.setGlyphs('0123456789');
    sys.spawn(spawnOf('11', { life: 0.5, position: [1, 0, 0] }));
    sys.update(0.2);
    sys.spawn(spawnOf('222', { life: 1, position: [2, 0, 0] }));
    sys.spawn(spawnOf('3', { life: 0.2, position: [3, 0, 0] }));
    sys.spawn(spawnOf('44', { life: 1, position: [4, 0, 0] }));
    expect(sys.count).toBe(8);
    sys.build();
    sys.update(0.1);
    expect(sys.count).toBe(8);
    expect(sys.build().dirty).toBe(false);
    sys.update(0.15);
    // 时刻 0.45：'3'（0.2 出生、寿命 0.2）到期；'11'（寿命 0.5）还在
    expect(sys.count).toBe(7);
    sys.update(0.1);
    const { data, count, dirty } = sys.build();
    expect(count).toBe(5);
    expect(dirty).toBe(true);
    const anchors = Array.from({ length: count }, (_, i) => data[i * TEXT_INSTANCE_FLOATS]!);
    expect(anchors).toEqual([2, 2, 2, 4, 4]);
    // 出生时刻原样留着：着色器按 时钟 − 出生时刻 算年龄
    expect(data[3]).toBeCloseTo(0.2, 6);
    expect(sys.time).toBeCloseTo(0.55, 6);
  });

  it('场上没有数字时时钟归零（长时间运行不丢精度）；clear 也归零', async () => {
    const sys = new FloatTextSystem(fakeRasterizer());
    await sys.setGlyphs('1');
    sys.update(100);
    expect(sys.time).toBe(0);
    sys.spawn(spawnOf('1', { life: 0.3 }));
    sys.update(0.2);
    expect(sys.time).toBeCloseTo(0.2, 6);
    sys.update(0.2);
    expect(sys.count).toBe(0);
    sys.update(0.2);
    expect(sys.time).toBe(0);
    sys.spawn(spawnOf('1'));
    sys.update(0.1);
    sys.clear();
    expect(sys.count).toBe(0);
    expect(sys.time).toBe(0);
    expect(sys.build().dirty).toBe(true);
  });

  it('500 个四位数同时存在：2000 个实例都在；超过 maxGlyphs 的不再接', async () => {
    const sys = new FloatTextSystem(fakeRasterizer());
    await sys.setGlyphs('0123456789');
    for (let i = 0; i < 500; i++) sys.spawn(spawnOf(String(1000 + i), { position: [i, 0, 0] }));
    const { data, count } = sys.build();
    expect(count).toBe(2000);
    expect(data[1999 * TEXT_INSTANCE_FLOATS]).toBe(499);
    sys.maxGlyphs = 2002;
    sys.spawn(spawnOf('123'));
    expect(sys.count).toBe(2000);
    sys.spawn(spawnOf('12'));
    expect(sys.count).toBe(2002);
  });

  it('栅格化失败：这一次的 Promise 拒绝，之后再登记照常能用', async () => {
    let fail = true;
    const ok = fakeRasterizer();
    const sys = new FloatTextSystem((chars, font, layout) => {
      if (fail) throw new Error('画布坏了');
      return ok(chars, font, layout);
    });
    await expect(sys.setGlyphs('1')).rejects.toThrow('画布坏了');
    expect(sys.has('1')).toBe(false);
    fail = false;
    await sys.setGlyphs('2');
    expect(sys.has('1')).toBe(true);
    expect(sys.has('2')).toBe(true);
  });

  it('位移的总量 = 初速度 ÷ 阻尼（给客户端排版用的常数）', () => {
    expect(FLOAT_TEXT_DRAG).toBeGreaterThan(0);
    const total = 0.12 / FLOAT_TEXT_DRAG;
    expect(total).toBeCloseTo(0.04, 6);
  });
});
