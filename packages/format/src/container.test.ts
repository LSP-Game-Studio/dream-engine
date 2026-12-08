import { describe, expect, it } from 'vitest';
import { decodeModel, encodeModel } from './container';
import type { ModelData } from './types';

function sample(): ModelData {
  return {
    name: '测试·木桩',
    source: 'procedural',
    meshes: [
      {
        name: 'body',
        positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        colors: new Float32Array([1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1]),
        joints: new Uint16Array([0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0]),
        weights: new Float32Array([0.5, 0.5, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
        indices: new Uint32Array([0, 1, 2]),
        submeshes: [{ start: 0, count: 3, material: 0 }],
        bounds: { min: [0, 0, 0], max: [1, 1, 0] },
      },
    ],
    materials: [
      { name: 'wood', baseColor: [0.4, 0.3, 0.2, 1], alphaMode: 'opaque', doubleSided: false, outline: true },
    ],
    textures: [{ name: 't', mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3, 4, 5]), srgb: true }],
    skeleton: {
      name: 'rig',
      joints: [
        { name: 'root', parent: -1, rest: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] } },
        { name: 'tip', parent: 0, rest: { t: [0, 1, 0], r: [0, 0, 0, 1], s: [1, 1, 1] } },
      ],
      inverseBind: new Float32Array(32).fill(0.25),
      sockets: [{ name: 'weapon_r', joint: 1, offset: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] } }],
    },
    clips: [
      {
        name: 'sway',
        duration: 1,
        loop: true,
        tracks: [{ joint: 1, r: { times: new Float32Array([0, 1]), values: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1]) } }],
        markers: [{ name: 'hit', time: 0.4 }],
      },
    ],
  };
}

describe('.wxm 容器', () => {
  it('编码再解码得到相同的数据', () => {
    const model = sample();
    const back = decodeModel(encodeModel(model));
    expect(back).toEqual(model);
    expect(back.meshes[0]!.joints).toBeInstanceOf(Uint16Array);
    expect(back.meshes[0]!.indices).toBeInstanceOf(Uint32Array);
    expect(back.textures[0]!.bytes).toBeInstanceOf(Uint8Array);
  });

  it('未定义的可选字段不写入，解码后仍然缺省', () => {
    const back = decodeModel(encodeModel(sample()));
    expect('uvs' in back.meshes[0]!).toBe(false);
    expect('texture' in back.materials[0]!).toBe(false);
  });

  it('能从一个更大缓冲的中间位置解码', () => {
    const encoded = encodeModel(sample());
    const big = new Uint8Array(encoded.byteLength + 7);
    big.set(encoded, 3);
    expect(decodeModel(big.subarray(3, 3 + encoded.byteLength))).toEqual(sample());
  });

  it('拒绝不是 .wxm 的数据', () => {
    expect(() => decodeModel(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toThrow();
  });
});
