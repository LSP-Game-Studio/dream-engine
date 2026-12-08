// 管线里各个小零件的单元测试，以及对 .cache 里已有产物的回归检查（没有产物时跳过）。
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeModel, type ClipData, type MeshData, type ModelData, type SkeletonData } from '@dream/format';
import { describe, expect, it } from 'vitest';
import { computeBounds } from './convert';
import { describeSecret, parseEnvFile, readSecret } from './gen';
import { formatSummary, summarize } from './inspect';
import { attackMarkers } from './markers';
import { mat4Decompose, mat4FromTrs, mat4Invert, mat4Mul, quatFromAxisAngle, quatMul, quatRotate } from './math';
import { computeOutlineNormals, relaxNormals } from './outline';
import { cacheDir } from './paths';
import { drawMesh, fitCamera, Surface } from './raster';
import { simplifyMesh } from './simplify';
import { roundTripProblems, validateModel } from './verify';

describe('math', () => {
  it('TRS 合成与分解互逆，求逆正确', () => {
    const t = [1, -2, 3] as const, r = quatFromAxisAngle([0.3, 1, -0.2], 1.234), s = [2, 2, 2] as const;
    const m = mat4FromTrs(t, r, s);
    const d = mat4Decompose(m);
    for (let k = 0; k < 3; k++) {
      expect(d.t[k]).toBeCloseTo(t[k]!, 9);
      expect(d.s[k]).toBeCloseTo(2, 9);
    }
    const dot = Math.abs(d.r[0] * r[0] + d.r[1] * r[1] + d.r[2] * r[2] + d.r[3] * r[3]);
    expect(dot).toBeCloseTo(1, 9);
    const id = mat4Mul(m, mat4Invert(m));
    for (let i = 0; i < 16; i++) expect(id[i]).toBeCloseTo(i % 5 === 0 ? 1 : 0, 9);
    // 四元数旋转与矩阵一致
    const v = quatRotate(quatMul(r, [0, 0, 0, 1]), [1, 0, 0]);
    expect(v[0]).toBeCloseTo(m[0]! / 2, 9);
    expect(v[1]).toBeCloseTo(m[1]! / 2, 9);
    expect(v[2]).toBeCloseTo(m[2]! / 2, 9);
  });
});

/** 每个面各自 4 个顶点的立方体（硬边：同一个角有 3 个顶点、3 个法线） */
function hardCube(): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } {
  const positions: number[] = [], normals: number[] = [], indices: number[] = [];
  const faces: [number[], number[], number[]][] = [
    [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
    [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
    [[0, 1, 0], [0, 0, 1], [1, 0, 0]],
    [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
    [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
    [[0, 0, -1], [0, 1, 0], [1, 0, 0]],
  ];
  for (const [n, u, v] of faces) {
    const base = positions.length / 3;
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      positions.push(n[0]! + u[0]! * a + v[0]! * b, n[1]! + u[1]! * a + v[1]! * b, n[2]! + u[2]! * a + v[2]! * b);
      normals.push(...n);
    }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { positions: Float32Array.from(positions), normals: Float32Array.from(normals), indices: Uint32Array.from(indices) };
}

describe('描边法线', () => {
  it('硬边立方体：同一个角上的 3 个顶点得到同一个对角线方向的法线', () => {
    const cube = hardCube();
    const out = computeOutlineNormals(cube.positions, cube.indices, undefined, cube.normals);
    const k = 1 / Math.sqrt(3);
    for (let i = 0; i < out.length; i += 3) {
      for (let c = 0; c < 3; c++) expect(out[i + c]).toBeCloseTo(Math.sign(cube.positions[i + c]!) * k, 5);
    }
  });

  it('正反抵消的双面薄片退回着色法线，不出 NaN', () => {
    const positions = Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const normals = Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1]);
    const out = computeOutlineNormals(positions, Uint32Array.from([0, 1, 2, 0, 2, 1]), undefined, normals);
    expect(Array.from(out)).toEqual(Array.from(normals));
  });

  it('法线松弛保持单位长度，并把相邻法线拉近', () => {
    const cube = hardCube();
    const relaxed = relaxNormals(cube.positions, cube.indices, cube.normals, 3, 0.5);
    for (let i = 0; i < relaxed.length; i += 3) expect(Math.hypot(relaxed[i]!, relaxed[i + 1]!, relaxed[i + 2]!)).toBeCloseTo(1, 5);
    // 焊接后每个角只有一个法线，朝外
    expect(relaxed[0]! * cube.positions[0]! + relaxed[1]! * cube.positions[1]! + relaxed[2]! * cube.positions[2]!).toBeGreaterThan(0.9);
  });
});

function gridMesh(n: number): MeshData {
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], indices: number[] = [];
  for (let y = 0; y <= n; y++) {
    for (let x = 0; x <= n; x++) {
      // 中间鼓一个包，四周是平的
      const dx = x / n - 0.5, dy = y / n - 0.5;
      positions.push(x / n, y / n, 0.3 * Math.exp(-(dx * dx + dy * dy) * 40));
      normals.push(0, 0, 1);
      uvs.push(x / n, 1 - y / n);
    }
  }
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const a = y * (n + 1) + x;
      indices.push(a, a + 1, a + n + 2, a, a + n + 2, a + n + 1);
    }
  }
  const p = Float32Array.from(positions);
  const idx = Uint32Array.from(indices);
  return { name: 'grid', positions: p, normals: Float32Array.from(normals), uvs: Float32Array.from(uvs), indices: idx, submeshes: [{ start: 0, count: idx.length, material: 0 }], bounds: computeBounds(p) };
}

describe('减面', () => {
  it('减到目标面数，顶点是原顶点的子集（UV 原样带过来），包围盒基本不变', async () => {
    const mesh = gridMesh(40);
    const { mesh: low, result } = await simplifyMesh(mesh, { targetTriangles: 400 });
    expect(result.triangles).toBeLessThanOrEqual(400);
    expect(result.triangles).toBeGreaterThan(200);
    expect(low.indices.length).toBe(result.triangles * 3);
    expect(low.submeshes).toEqual([{ start: 0, count: low.indices.length, material: 0 }]);
    // 这个网格里 uv = (x, 1 − y)：子集顶点仍然满足
    for (let v = 0; v < low.positions.length / 3; v++) {
      expect(low.uvs![v * 2]).toBeCloseTo(low.positions[v * 3]!, 6);
      expect(low.uvs![v * 2 + 1]).toBeCloseTo(1 - low.positions[v * 3 + 1]!, 6);
    }
    expect(low.bounds.max[2]).toBeGreaterThan(0.25); // 鼓包还在
    expect(low.outlineNormals!.length).toBe(low.positions.length);
    const model: ModelData = { name: 'grid', source: 'procedural', meshes: [low], materials: [{ name: 'm', baseColor: [1, 1, 1, 1], alphaMode: 'opaque', doubleSided: false, outline: true }], textures: [], clips: [] };
    expect(validateModel(model)).toEqual([]);
  });

  it('metricPositions 里放大的区域会多留面', async () => {
    const mesh = gridMesh(40);
    // 把左半边在度量空间里沿 z 放大 6 倍：鼓包的左半边"更弯"，应该比右半边留下更多顶点
    const metric = Float32Array.from(mesh.positions);
    for (let i = 0; i < metric.length; i += 3) if (metric[i]! < 0.5) metric[i + 2] = metric[i + 2]! * 6;
    const { mesh: low } = await simplifyMesh(mesh, { targetTriangles: 300, metricPositions: metric });
    let left = 0, right = 0;
    for (let i = 0; i < low.positions.length; i += 3) {
      if (low.positions[i]! < 0.45) left++;
      else if (low.positions[i]! > 0.55) right++;
    }
    expect(left).toBeGreaterThan(right);
  });
});

describe('攻击标记', () => {
  const skeleton: SkeletonData = {
    name: 's',
    joints: [
      { name: 'root', parent: -1, rest: { t: [0, 1, 0], r: [0, 0, 0, 1], s: [1, 1, 1] } },
      { name: 'arm', parent: 0, rest: { t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] } },
      { name: 'hand', parent: 1, rest: { t: [0.7, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] } },
    ],
    inverseBind: new Float32Array(48),
    sockets: [],
  };
  const swing = (keys: [number, number][]): ClipData => ({
    name: 'Attack1',
    duration: keys[keys.length - 1]![0],
    loop: false,
    tracks: [{ joint: 1, r: { times: Float32Array.from(keys.map((k) => k[0])), values: Float32Array.from(keys.flatMap((k) => quatFromAxisAngle([0, 0, 1], k[1]))) } }],
    markers: [],
  });

  it('慢慢抬手、0.5–0.6 秒猛挥、之后停住：hit 落在挥击段，前后标记顺序正确', () => {
    const clip = swing([[0, 0], [0.5, -0.6], [0.6, 1.6], [0.7, 1.7], [1.2, 1.7]]);
    const m = Object.fromEntries(attackMarkers(clip, skeleton).map((k) => [k.name, k.time]));
    expect(m.hit).toBeGreaterThan(0.5);
    expect(m.hit).toBeLessThan(0.62);
    expect(m.windup_end).toBeGreaterThan(0.4);
    expect(m.windup_end).toBeLessThan(m.hit!);
    expect(m.recover_end).toBeGreaterThan(m.hit!);
    expect(m.recover_end).toBeLessThan(0.8); // 0.7 秒以后不动了
  });

  it('两段挥击：第二下记为 hit_2', () => {
    const clip = swing([[0, 0], [0.3, -0.5], [0.4, 1.5], [0.9, 1.4], [1.0, -0.6], [1.5, -0.6]]);
    const names = attackMarkers(clip, skeleton).map((k) => k.name);
    expect(names).toEqual(['windup_end', 'hit', 'hit_2', 'recover_end']);
  });

  it('几乎不动的片段退回固定比例', () => {
    const clip = swing([[0, 0], [2, 0.05]]);
    expect(attackMarkers(clip, skeleton)).toEqual([
      { name: 'windup_end', time: 0.6 },
      { name: 'hit', time: 0.9 },
      { name: 'recover_end', time: 1.7 },
    ]);
  });
});

describe('gen：密钥读取', () => {
  it('解析 .env：注释、空行、引号、export 前缀', () => {
    const env = parseEnvFile(['# 注释', '', 'SD_API_KEY=abc123', 'export TRIPO_API_KEY="tsk_xyz"', "OTHER='q'", '坏行'].join('\n'));
    expect(env.get('SD_API_KEY')).toBe('abc123');
    expect(env.get('TRIPO_API_KEY')).toBe('tsk_xyz');
    expect(env.get('OTHER')).toBe('q');
    expect(env.size).toBe(3);
  });

  it('环境变量优先于 .env.local，.env.local 优先于 .env；描述里不含密钥内容', () => {
    const dir = mkdtempSync(join(tmpdir(), 'assets-gen-'));
    writeFileSync(join(dir, '.env'), 'SD_API_KEY=from_env_file\nTRIPO_API_KEY=tripo_from_env_file\n');
    writeFileSync(join(dir, '.env.local'), 'SD_API_KEY=from_local_file\n');
    expect(readSecret('SD_API_KEY', { SD_API_KEY: 'from_process' }, dir)).toEqual({ value: 'from_process', from: 'env' });
    expect(readSecret('SD_API_KEY', {}, dir)).toEqual({ value: 'from_local_file', from: '.env.local' });
    const tripo = readSecret('TRIPO_API_KEY', {}, dir);
    expect(tripo).toEqual({ value: 'tripo_from_env_file', from: '.env' });
    const text = describeSecret('TRIPO_API_KEY', tripo);
    expect(text).toContain('已设置');
    expect(text).not.toContain('tripo_from_env_file');
    expect(describeSecret('SD_API_KEY', undefined)).toContain('未设置');
    expect(readSecret('SD_API_KEY', {}, mkdtempSync(join(tmpdir(), 'assets-gen-empty-')))).toBeUndefined();
  });
});

describe('软件光栅化器', () => {
  it('画一个三角形：中心像素被覆盖，角落是背景；背面被剔除', () => {
    const positions = Float32Array.from([-1, -1, 0, 1, -1, 0, 0, 1, 0]);
    const mesh: MeshData = { name: 't', positions, normals: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: Uint32Array.from([0, 1, 2]), submeshes: [{ start: 0, count: 3, material: 0 }], bounds: computeBounds(positions) };
    const materials = [{ name: 'm', baseColor: [1, 0, 0, 1] as [number, number, number, number], alphaMode: 'opaque' as const, doubleSided: false, outline: false, unlit: true }];
    const render = (yaw: number): Surface => {
      const surface = new Surface(32, 32, 1, [0, 0, 0]);
      drawMesh(surface, fitCamera(mesh.bounds, yaw, 0, 1, { ortho: true }), { mesh, materials, textures: [] });
      return surface;
    };
    const front = render(0);
    expect(front.coverage()[16 * 32 + 16]).toBe(1);
    expect(front.coverage()[0]).toBe(0);
    const rgb = front.resolve();
    expect([rgb[(16 * 32 + 16) * 3], rgb[(16 * 32 + 16) * 3 + 1]]).toEqual([255, 0]);
    expect(render(180).coverage().reduce((a, b) => a + b, 0)).toBe(0);
  });
});

// ───────────── 已生成产物的回归检查（.cache 不入库；没跑过转换命令时整组跳过） ─────────────
const outputs: string[] = [];
for (const dir of [join(cacheDir, 'placeholder', 'chars'), join(cacheDir, 'placeholder', 'weapons'), join(cacheDir, 'generated')]) {
  if (existsSync(dir)) outputs.push(...readdirSync(dir).filter((f) => f.endsWith('.wxm')).map((f) => join(dir, f)));
}

describe.skipIf(outputs.length === 0)('.cache 里的产物', () => {
  it.each(outputs.map((f) => [f.slice(cacheDir.length + 1), f]))('%s：结构自检 + 往返', async (_label, file) => {
    const model = decodeModel(new Uint8Array(readFileSync(file)));
    expect(validateModel(model)).toEqual([]);
    expect(roundTripProblems(model)).toEqual([]);
    const summary = await summarize(model);
    expect(summary.tris).toBeGreaterThan(0);
    expect(formatSummary(summary)).toContain(model.name);
    expect(['placeholder', 'generated']).toContain(model.source);
    for (const t of summary.textures) expect(Math.max(t.width, t.height)).toBeLessThanOrEqual(1024);
  });

  it.skipIf(!existsSync(join(cacheDir, 'generated', 'hero_tripo_raw.wxm')))('主角：米制、脚底在 0、面数在预算内、只有一张 1024 的底色贴图', async () => {
    const model = decodeModel(new Uint8Array(readFileSync(join(cacheDir, 'generated', 'hero_tripo_raw.wxm'))));
    const s = await summarize(model);
    expect(model.source).toBe('generated');
    expect(s.tris).toBeGreaterThanOrEqual(10000);
    expect(s.tris).toBeLessThanOrEqual(14000);
    expect(Math.abs(s.bounds.min[1])).toBeLessThan(0.005); // 减面可能删掉最低的那个顶点，差在毫米级
    expect(s.height).toBeGreaterThan(1.7);
    expect(s.height).toBeLessThan(1.95);
    expect(s.joints).toBe(41);
    expect(s.textures).toHaveLength(1);
    expect(s.textures[0]).toMatchObject({ width: 1024, height: 1024, mimeType: 'image/webp' });
    expect(model.meshes[0]!.outlineNormals).toBeDefined();
  });
});
