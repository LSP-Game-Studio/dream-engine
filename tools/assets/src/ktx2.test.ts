// 贴图压成 KTX2：真的编一张、解回来（vendor/basis 的编码器），尺寸的规矩、哪些贴图不压、缓存、meta.json 的写法。
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ModelData, TextureData } from '@dream/format';
import sharp from 'sharp';
import { afterAll, describe, expect, it } from 'vitest';
import { KTX2_MIME, decodeKtx2, encodeKtx2, isKtx2, ktx2Header, ktx2Model, ktx2Size, ktx2Texture, parseKtx2, textureRoles } from './ktx2';
import { decodeTextureRgba, textureSize } from './textures';
import { validateModel } from './verify';

/** 一张平缓的渐变图（压缩不该把它压坏） */
function gradient(w: number, h: number, alpha = 255): Uint8Array {
  const px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      px[i] = Math.round((x / (w - 1)) * 200) + 20;
      px[i + 1] = Math.round((y / (h - 1)) * 200) + 20;
      px[i + 2] = 90;
      px[i + 3] = alpha;
    }
  }
  return px;
}

function psnr(a: Uint8Array, b: Uint8Array): number {
  let se = 0, n = 0;
  for (let i = 0; i < a.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const d = a[i + c]! - b[i + c]!;
      se += d * d;
      n++;
    }
  }
  return se === 0 ? 99 : 10 * Math.log10((255 * 255) / (se / n));
}

async function webp(w: number, h: number, srgb: boolean, name = 't'): Promise<TextureData> {
  const bytes = await sharp(Buffer.from(gradient(w, h)), { raw: { width: w, height: h, channels: 4 } }).removeAlpha().webp({ lossless: true }).toBuffer();
  return { name, mimeType: 'image/webp', bytes: new Uint8Array(bytes), srgb };
}

const tmp = mkdtempSync(join(tmpdir(), 'ktx2-test-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('ktx2Size', () => {
  it('取不大于原尺寸的、块宽和 4 的公倍数', () => {
    expect([1024, 512, 2048, 300].map((n) => ktx2Size(n, 6))).toEqual([1020, 504, 2040, 300]);
    expect([1024, 510, 30].map((n) => ktx2Size(n, 4))).toEqual([1024, 508, 28]);
    expect([1024, 510].map((n) => ktx2Size(n, 8))).toEqual([1024, 504]);
    expect(ktx2Size(5, 6)).toBe(12);
  });
});

describe('encodeKtx2 / decodeKtx2（真的编码器）', () => {
  it('6 × 6 的块：文件头对、带整条 mip 链、解回来和原图差不多', async () => {
    const src = gradient(48, 24);
    const file = await encodeKtx2(src, 48, 24, { srgb: true, block: 6, quality: 75, effort: 2 });
    expect(isKtx2(file)).toBe(true);
    expect(ktx2Header(file)).toEqual({ width: 48, height: 24, levels: 6 });
    const back = await decodeKtx2(file);
    expect(back).toMatchObject({ width: 48, height: 24, levels: 6, block: 6, srgb: true, alpha: false });
    expect(back.data.length).toBe(48 * 24 * 4);
    expect(psnr(src, back.data)).toBeGreaterThan(34);
  });

  it('线性的数据贴图标成线性；用到透明度的留着 alpha', async () => {
    const linear = await decodeKtx2(await encodeKtx2(gradient(24, 24), 24, 24, { srgb: false, block: 6, quality: 90, effort: 2 }));
    expect(linear.srgb).toBe(false);
    const cut = gradient(24, 24);
    for (let i = 3; i < cut.length / 2; i += 4) cut[i] = 0;
    const withAlpha = await decodeKtx2(await encodeKtx2(cut, 24, 24, { srgb: true, block: 4, quality: 75, effort: 2 }));
    expect(withAlpha).toMatchObject({ alpha: true, block: 4 });
    expect(withAlpha.data[3]).toBeLessThan(40);
    expect(withAlpha.data[withAlpha.data.length - 1]).toBeGreaterThan(215);
  });

  it('尺寸不合规矩的不编', async () => {
    await expect(encodeKtx2(gradient(20, 24), 20, 24, { srgb: true, block: 6, quality: 75, effort: 2 })).rejects.toThrow('12 的倍数');
    await expect(encodeKtx2(new Uint8Array(8), 24, 24, { srgb: true, block: 6, quality: 75, effort: 2 })).rejects.toThrow('对不上');
  });
});

describe('ktx2Texture', () => {
  it('大的贴图缩到 12 的倍数再压；小的、已经是 KTX2 的原样留着', async () => {
    const big = await ktx2Texture(await webp(300, 280, true), 'color', { effort: 1 });
    expect(big.texture.mimeType).toBe(KTX2_MIME);
    expect(big.report.to).toMatchObject({ width: 300, height: 276 });
    expect(await textureSize(big.texture.bytes)).toEqual({ width: 300, height: 276 });
    // 解回来的像素（接触表走的那条路）和缩过的原图差不多
    const back = await decodeTextureRgba(big.texture.bytes);
    expect(psnr(gradient(300, 276), back.data)).toBeGreaterThan(34);

    const small = await ktx2Texture(await webp(256, 128, true), 'color');
    expect(small.texture.mimeType).toBe('image/webp');
    expect(small.report).toMatchObject({ to: null, skipped: '不大于 256，留着无损的' });

    const again = await ktx2Texture(big.texture, 'color');
    expect(again.texture).toBe(big.texture);
    expect(again.report).toMatchObject({ to: null, skipped: '已经是 KTX2', from: { width: 300, height: 276 } });
  });

  it('给了缓存目录：第二次直接取，字节一样；参数变了重新编', async () => {
    const dir = join(tmp, 'cache');
    const src = await webp(264, 264, false);
    const first = await ktx2Texture(src, 'normal', { cacheDir: dir, effort: 1 });
    expect(first.report.cached).toBe(false);
    expect(readdirSync(dir).length).toBe(1);
    const second = await ktx2Texture(src, 'normal', { cacheDir: dir, effort: 1 });
    expect(second.report.cached).toBe(true);
    expect(Buffer.from(second.texture.bytes).equals(Buffer.from(first.texture.bytes))).toBe(true);
    const other = await ktx2Texture(src, 'normal', { cacheDir: dir, effort: 1, block: 4 });
    expect(other.report.cached).toBe(false);
    expect(readdirSync(dir).length).toBe(2);
    expect(existsSync(dir)).toBe(true);
  });
});

describe('ktx2Model', () => {
  it('按材质的引用认出每张贴图的用处；压完的模型过得了自检', async () => {
    const model: ModelData = {
      name: 'm',
      source: 'generated',
      meshes: [],
      materials: [
        { name: 'a', kind: 'pbr', baseColor: [1, 1, 1, 1], texture: 0, normalTexture: 1, ormTexture: 2, alphaMode: 'opaque', doubleSided: false, outline: false } as unknown as ModelData['materials'][number],
      ],
      textures: [await webp(264, 264, true, 'c'), await webp(264, 264, false, 'n'), await webp(64, 64, false, 'o')],
      clips: [],
    } as unknown as ModelData;
    expect(textureRoles(model)).toEqual(['color', 'normal', 'orm']);
    const r = await ktx2Model(model, { effort: 1 });
    expect(r.report.map((t) => [t.role, t.to === null])).toEqual([['color', false], ['normal', false], ['orm', true]]);
    expect(r.model.textures.map((t) => t.mimeType)).toEqual([KTX2_MIME, KTX2_MIME, 'image/webp']);
    expect(r.model.textures.map((t) => t.srgb)).toEqual([true, false, false]);
    // 原来的模型没被改
    expect(model.textures[0]!.mimeType).toBe('image/webp');
    expect(validateModel(r.model).filter((p) => p.includes('贴图'))).toEqual([]);
    // 类型和文件头对不上的会被自检指出来
    const lying = { ...r.model, textures: [{ ...r.model.textures[0]!, mimeType: 'image/webp' }, ...r.model.textures.slice(1)] };
    expect(validateModel(lying).some((p) => p.includes('KTX2'))).toBe(true);
  });
});

describe('parseKtx2（meta.json 的写法）', () => {
  it('true、块宽、质量；不写就是不压', () => {
    expect(parseKtx2(undefined, 'm')).toBeUndefined();
    expect(parseKtx2(false, 'm')).toBeUndefined();
    expect(parseKtx2(true, 'm')).toEqual({});
    expect(parseKtx2({ block: 4, quality: { color: 85 } }, 'm')).toEqual({ block: 4, quality: { color: 85 } });
  });

  it('写错了报出来在哪', () => {
    expect(() => parseKtx2({ block: 5 }, 'x/meta.json')).toThrow('x/meta.json：ktx2.block');
    expect(() => parseKtx2({ blok: 6 }, 'm')).toThrow('不认得 blok');
    expect(() => parseKtx2({ quality: { colour: 80 } }, 'm')).toThrow('不认得 colour');
    expect(() => parseKtx2('yes', 'm')).toThrow('ktx2 要写');
  });
});
