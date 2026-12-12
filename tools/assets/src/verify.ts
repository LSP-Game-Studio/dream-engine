// ModelData 的结构自检 + .wxm 往返检查。转换命令的产物都应该零问题。
import { decodeModel, encodeModel, type ModelData } from '@dream/format';
import { isKtx2, ktx2Header } from './ktx2';

/** 返回发现的问题；空数组 = 通过 */
export function validateModel(model: ModelData): string[] {
  const problems: string[] = [];
  const bad = (msg: string): void => {
    if (problems.length < 50) problems.push(msg);
  };
  const jointCount = model.skeleton?.joints.length ?? 0;
  const finite = (arr: ArrayLike<number>, label: string): void => {
    for (let i = 0; i < arr.length; i++) {
      if (!Number.isFinite(arr[i]!)) {
        bad(`${label} 里有非有限数（下标 ${i}）`);
        return;
      }
    }
  };

  if (model.meshes.length === 0) bad('没有网格');
  model.meshes.forEach((mesh, mi) => {
    const tag = `网格#${mi}`;
    const n = mesh.positions.length / 3;
    if (!Number.isInteger(n) || n === 0) bad(`${tag} positions 长度不对`);
    if (mesh.normals.length !== n * 3) bad(`${tag} normals 长度不对`);
    if (mesh.uvs && mesh.uvs.length !== n * 2) bad(`${tag} uvs 长度不对`);
    if (mesh.colors && mesh.colors.length !== n * 4) bad(`${tag} colors 长度不对`);
    if (mesh.outlineNormals && mesh.outlineNormals.length !== n * 3) bad(`${tag} outlineNormals 长度不对`);
    if (mesh.ao && mesh.ao.length !== n) bad(`${tag} ao 长度不对`);
    finite(mesh.positions, `${tag} positions`);
    finite(mesh.normals, `${tag} normals`);
    if (mesh.uvs) finite(mesh.uvs, `${tag} uvs`);
    for (const [arr, label] of [[mesh.normals, 'normals'], [mesh.outlineNormals, 'outlineNormals']] as const) {
      if (!arr) continue;
      for (let i = 0; i < arr.length; i += 3) {
        const l = Math.hypot(arr[i]!, arr[i + 1]!, arr[i + 2]!);
        if (Math.abs(l - 1) > 1e-2) {
          bad(`${tag} ${label} 第 ${i / 3} 个不是单位向量（长度 ${l.toFixed(4)}）`);
          break;
        }
      }
    }
    if (mesh.indices.length % 3 !== 0) bad(`${tag} indices 个数不是 3 的倍数`);
    for (let i = 0; i < mesh.indices.length; i++) {
      if (mesh.indices[i]! >= n) {
        bad(`${tag} 索引越界（${mesh.indices[i]} ≥ ${n}）`);
        break;
      }
    }
    let covered = 0;
    for (const sub of mesh.submeshes) {
      if (sub.start !== covered) bad(`${tag} submesh 不是首尾相接的（start ${sub.start}，期望 ${covered}）`);
      if (sub.count % 3 !== 0) bad(`${tag} submesh 的 count 不是 3 的倍数`);
      if (sub.material < 0 || sub.material >= model.materials.length) bad(`${tag} submesh 的材质下标越界`);
      covered = sub.start + sub.count;
    }
    if (covered !== mesh.indices.length) bad(`${tag} submesh 没有覆盖全部索引`);
    if ((mesh.joints === undefined) !== (mesh.weights === undefined)) bad(`${tag} joints 和 weights 必须同时有或同时没有`);
    if (mesh.joints && mesh.weights) {
      if (!model.skeleton) bad(`${tag} 有蒙皮数据却没有骨架`);
      if (mesh.joints.length !== n * 4 || mesh.weights.length !== n * 4) bad(`${tag} joints / weights 长度不对`);
      for (let v = 0; v < n; v++) {
        let sum = 0;
        for (let k = 0; k < 4; k++) {
          const w = mesh.weights[v * 4 + k]!;
          sum += w;
          if (w < 0 || !Number.isFinite(w)) bad(`${tag} 顶点 ${v} 有负的或非有限的权重`);
          if (mesh.joints[v * 4 + k]! >= jointCount) bad(`${tag} 顶点 ${v} 的关节下标越界`);
        }
        if (Math.abs(sum - 1) > 1e-3) {
          bad(`${tag} 顶点 ${v} 的权重和是 ${sum.toFixed(4)}`);
          break;
        }
      }
    } else if (model.skeleton) bad(`${tag} 模型有骨架但网格没有蒙皮数据`);
    for (let k = 0; k < 3; k++) {
      let lo = Infinity, hi = -Infinity;
      for (let i = k; i < mesh.positions.length; i += 3) {
        lo = Math.min(lo, mesh.positions[i]!);
        hi = Math.max(hi, mesh.positions[i]!);
      }
      if (Math.abs(lo - mesh.bounds.min[k]!) > 1e-4 || Math.abs(hi - mesh.bounds.max[k]!) > 1e-4) {
        bad(`${tag} bounds 与顶点不符`);
        break;
      }
    }
  });

  model.materials.forEach((m, i) => {
    if (m.texture !== undefined && (m.texture < 0 || m.texture >= model.textures.length)) bad(`材质#${i} 的贴图下标越界`);
    for (const [label, t] of [['法线', m.normalTexture], ['遮蔽粗糙金属', m.ormTexture]] as const) {
      if (t === undefined) continue;
      // 细节层级的文件不带贴图（运行时借 LOD0 的），下标照理也去掉了；带着贴图的文件才查下标
      if (t < 0 || t >= model.textures.length) bad(`材质#${i} 的${label}贴图下标越界`);
      else if (model.textures[t]!.srgb) bad(`材质#${i} 的${label}贴图标成了 sRGB（要是线性的）`);
    }
    for (const [label, v] of [['粗糙度', m.roughness], ['金属度', m.metallic]] as const) {
      if (v !== undefined && !(v >= 0 && v <= 1)) bad(`材质#${i} 的${label} ${v} 不在 0…1`);
    }
    if (m.alphaMode === 'mask' && m.alphaCutoff === undefined) bad(`材质#${i} 是 mask 却没有 alphaCutoff`);
  });
  model.textures.forEach((t, i) => {
    if (t.bytes.byteLength === 0) bad(`贴图#${i} 是空的`);
    if (!['image/png', 'image/webp', 'image/jpeg', 'image/ktx2'].includes(t.mimeType)) bad(`贴图#${i} 的类型 ${t.mimeType} 不在约定里`);
    // KTX2（ktx2.ts）：类型和文件头得对上；宽高是 4 的倍数桌面才转得成 BC7（不是的话在桌面上不压，画面一样、多占显存）
    if ((t.mimeType === 'image/ktx2') !== isKtx2(t.bytes)) bad(`贴图#${i} 的类型写的是 ${t.mimeType}，文件头${isKtx2(t.bytes) ? '是' : '不是'} KTX2`);
    else if (isKtx2(t.bytes)) {
      const h = ktx2Header(t.bytes);
      if (h.width % 4 !== 0 || h.height % 4 !== 0) bad(`贴图#${i} 是 KTX2，宽高 ${h.width}×${h.height} 不是 4 的倍数（桌面上转不成 BC7；尺寸用 ktx2Size 取）`);
    }
  });

  const sk = model.skeleton;
  if (sk) {
    if (sk.inverseBind.length !== jointCount * 16) bad('inverseBind 长度不对');
    finite(sk.inverseBind, 'inverseBind');
    const names = new Set<string>();
    sk.joints.forEach((j, i) => {
      if (j.parent >= i || j.parent < -1) bad(`关节 ${j.name}（#${i}）的父关节 ${j.parent} 没有排在它前面`);
      if (names.has(j.name)) bad(`关节重名：${j.name}`);
      names.add(j.name);
      if (Math.abs(Math.hypot(...j.rest.r) - 1) > 1e-3) bad(`关节 ${j.name} 的静止旋转不是单位四元数`);
      finite([...j.rest.t, ...j.rest.r, ...j.rest.s], `关节 ${j.name} 的静止姿势`);
    });
    for (const s of sk.sockets) if (s.joint < 0 || s.joint >= jointCount) bad(`挂点 ${s.name} 的关节下标越界`);
  }
  const clipNames = new Set<string>();
  for (const clip of model.clips) {
    const tag = `片段 ${clip.name}`;
    if (clipNames.has(clip.name)) bad(`片段重名：${clip.name}`);
    clipNames.add(clip.name);
    if (!(clip.duration >= 0)) bad(`${tag} 时长不对`);
    let lastJoint = -1;
    for (const jt of clip.tracks) {
      if (jt.joint < 0 || jt.joint >= jointCount) bad(`${tag} 轨道的关节下标越界`);
      if (jt.joint <= lastJoint) bad(`${tag} 轨道没有按关节下标升序、或同一关节出现两次`);
      lastJoint = jt.joint;
      for (const [track, width, label] of [[jt.t, 3, 't'], [jt.r, 4, 'r'], [jt.s, 3, 's']] as const) {
        if (!track) continue;
        if (track.times.length === 0) bad(`${tag} 关节 ${jt.joint} 的 ${label} 轨道是空的`);
        if (track.values.length !== track.times.length * width) bad(`${tag} 关节 ${jt.joint} 的 ${label} 轨道长度不对`);
        finite(track.values, `${tag} 关节 ${jt.joint} 的 ${label} 轨道`);
        for (let i = 0; i < track.times.length; i++) {
          const t = track.times[i]!;
          if (t < -1e-6 || t > clip.duration + 1e-4 || (i > 0 && t < track.times[i - 1]!)) {
            bad(`${tag} 关节 ${jt.joint} 的 ${label} 轨道时间不在 [0, 时长] 内或不是升序`);
            break;
          }
        }
        if (width === 4) {
          for (let i = 0; i < track.values.length; i += 4) {
            if (Math.abs(Math.hypot(track.values[i]!, track.values[i + 1]!, track.values[i + 2]!, track.values[i + 3]!) - 1) > 1e-3) {
              bad(`${tag} 关节 ${jt.joint} 的旋转轨道里有非单位四元数`);
              break;
            }
          }
        }
      }
    }
    let lastMarker = -Infinity;
    for (const m of clip.markers) {
      if (m.time < 0 || m.time > clip.duration + 1e-4) bad(`${tag} 标记 ${m.name} 的时间 ${m.time} 超出片段`);
      if (m.time < lastMarker) bad(`${tag} 标记不是按时间升序`);
      lastMarker = m.time;
    }
    const at = (name: string): number | undefined => clip.markers.find((m) => m.name === name)?.time;
    const w = at('windup_end'), h = at('hit'), r = at('recover_end');
    if (w !== undefined && h !== undefined && w > h) bad(`${tag} windup_end 在 hit 之后`);
    if (h !== undefined && r !== undefined && h > r) bad(`${tag} hit 在 recover_end 之后`);
  }
  return problems;
}

/** encode → decode → encode 字节一致，且解码结果逐字段相等 */
export function roundTripProblems(model: ModelData): string[] {
  const a = encodeModel(model);
  const decoded = decodeModel(a);
  const b = encodeModel(decoded);
  const problems: string[] = [];
  if (a.byteLength !== b.byteLength) problems.push(`往返后字节数变了：${a.byteLength} → ${b.byteLength}`);
  else {
    for (let i = 0; i < a.byteLength; i++) {
      if (a[i] !== b[i]) {
        problems.push(`往返后第 ${i} 字节不同`);
        break;
      }
    }
  }
  const same = (x: unknown, y: unknown, path: string): void => {
    if (problems.length > 5) return;
    if (ArrayBuffer.isView(x) && ArrayBuffer.isView(y)) {
      const xa = x as unknown as ArrayLike<number>, ya = y as unknown as ArrayLike<number>;
      if (x.constructor !== y.constructor || xa.length !== ya.length) return void problems.push(`${path}: 数组类型或长度不同`);
      for (let i = 0; i < xa.length; i++) if (xa[i] !== ya[i] && !(Number.isNaN(xa[i]!) && Number.isNaN(ya[i]!))) return void problems.push(`${path}[${i}] 不同`);
      return;
    }
    if (Array.isArray(x) && Array.isArray(y)) {
      if (x.length !== y.length) return void problems.push(`${path}: 长度不同`);
      x.forEach((v, i) => same(v, y[i], `${path}[${i}]`));
      return;
    }
    if (x !== null && y !== null && typeof x === 'object' && typeof y === 'object') {
      const keys = new Set([...Object.keys(x).filter((k) => (x as Record<string, unknown>)[k] !== undefined), ...Object.keys(y)]);
      for (const k of keys) same((x as Record<string, unknown>)[k], (y as Record<string, unknown>)[k], `${path}.${k}`);
      return;
    }
    if (x !== y) problems.push(`${path}: ${String(x)} ≠ ${String(y)}`);
  };
  same(model, decoded, 'model');
  return problems;
}
