// 水面的 GPU 一侧（假的设备）：两片水来回切时，换下来的那片的网格、贴图留着，换回来不重建、不重传；留的片数有上限，超出的先换下来的先丢
import { beforeAll, describe, expect, it } from 'vitest';
import { pickTargetFormats } from './settings';
import { WATER_STANDBY, WaterGpu } from './watergpu';
import { WaterState, buildWaterField } from './water';
import type { WaterSurface } from './water';

function fakeDevice(): { device: GPUDevice; made: { buffers: number; textures: number }; destroyed: { buffers: number; textures: number } } {
  const made = { buffers: 0, textures: 0 };
  const destroyed = { buffers: 0, textures: 0 };
  const device = {
    createBuffer: () => {
      made.buffers++;
      return { destroy: () => void destroyed.buffers++ };
    },
    createTexture: () => {
      made.textures++;
      return { destroy: () => void destroyed.textures++, createView: () => ({}) };
    },
    createBindGroup: () => ({}),
    createBindGroupLayout: () => ({}),
    createSampler: () => ({}),
    createPipelineLayout: () => ({}),
    queue: { writeBuffer: () => undefined, writeTexture: () => undefined },
  };
  return { device: device as unknown as GPUDevice, made, destroyed };
}

const surface = (x: number): WaterSurface => ({ field: buildWaterField([x, x + 8, 0, 8], 1, () => [3, 1, 1]), level: 0, meshStep: 1, far: 20 });

describe('WaterGpu：换下来的水留着', () => {
  // Node 里没有 WebGPU 的常量：补几个用得到的位标志
  beforeAll(() => {
    const g = globalThis as Record<string, unknown>;
    g.GPUBufferUsage ??= { VERTEX: 32, INDEX: 16, UNIFORM: 64, COPY_DST: 8 };
    g.GPUTextureUsage ??= { TEXTURE_BINDING: 4, COPY_DST: 2 };
    g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2 };
  });
  const make = () => {
    const f = fakeDevice();
    const pipes = { layouts: { frameMain: {} }, shaderModule: () => ({}), buildPipeline: () => undefined, formats: pickTargetFormats({}, false) };
    const water = new WaterState();
    const gpu = new WaterGpu(f.device, water, pipes as never, { noteUpload: () => undefined } as never);
    return { ...f, gpu, water };
  };

  it('A → B → A：第二次换回 A 不建新的网格和贴图；同一片再设一次什么都不做', () => {
    const t = make();
    const a = surface(0);
    const b = surface(20);
    t.gpu.setWater(a);
    const afterA = { ...t.made };
    t.gpu.setWater(b);
    const afterB = { ...t.made };
    expect(afterB.textures).toBe(afterA.textures + 1);
    t.gpu.setWater(a);
    expect(t.made.textures).toBe(afterB.textures);
    // uniform 只建一次：两片各两块（顶点、索引）+ 一块 uniform
    expect(t.made.buffers).toBe(afterB.buffers);
    expect(t.destroyed.textures).toBe(0);
    expect(t.water.surface).toBe(a);
    expect(t.gpu.waterGroup).not.toBeNull();
    expect(t.gpu.waterIndexCount).toBeGreaterThan(0);
    t.gpu.setWater(a);
    expect(t.made.textures).toBe(afterB.textures);
  });

  it(`拿掉水面（null）也留着；最多留 ${WATER_STANDBY} 片，超出的按换下来的先后丢掉`, () => {
    const t = make();
    const list = [surface(0), surface(20), surface(40), surface(60)];
    for (const s of list) t.gpu.setWater(s);
    // 现在用着第 4 片，换下来的留了最近的 WATER_STANDBY 片，更早的丢了
    expect(t.destroyed.textures).toBe(list.length - 1 - WATER_STANDBY);
    t.gpu.setWater(null);
    expect(t.water.surface).toBeNull();
    expect(t.gpu.waterGroup).toBeNull();
    const made = t.made.textures;
    t.gpu.setWater(list[3]!);
    expect(t.made.textures).toBe(made);
    // 最早换下来的那片已经丢了：换回去要重建
    t.gpu.setWater(list[0]!);
    expect(t.made.textures).toBe(made + 1);
  });
});
