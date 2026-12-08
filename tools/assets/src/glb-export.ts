// ModelData → GLB（只为了能在 Blender / 在线查看器里人工检查；运行时不用 GLB）。
// 贴图一律转成 PNG 内嵌，避免查看器不认 webp 扩展。
import { Document, NodeIO, type Node } from '@gltf-transform/core';
import type { ModelData } from '@dream/format';
import sharp from 'sharp';

export async function modelToGlb(model: ModelData): Promise<Uint8Array> {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const scene = doc.createScene(model.name);

  const textures = await Promise.all(
    model.textures.map(async (t) => doc.createTexture(t.name).setMimeType('image/png').setImage(new Uint8Array(await sharp(t.bytes).png().toBuffer()))),
  );
  const materials = model.materials.map((m) => {
    const mat = doc
      .createMaterial(m.name)
      .setBaseColorFactor(m.baseColor)
      .setAlphaMode(m.alphaMode === 'mask' ? 'MASK' : 'OPAQUE')
      .setDoubleSided(m.doubleSided)
      .setMetallicFactor(0)
      .setRoughnessFactor(1);
    if (m.alphaMode === 'mask') mat.setAlphaCutoff(m.alphaCutoff ?? 0.5);
    if (m.texture !== undefined && textures[m.texture]) mat.setBaseColorTexture(textures[m.texture]!);
    return mat;
  });

  const sk = model.skeleton;
  const jointNodes: Node[] = [];
  let skin = undefined;
  if (sk) {
    sk.joints.forEach((j, i) => {
      const node = doc.createNode(j.name).setTranslation(j.rest.t).setRotation(j.rest.r).setScale(j.rest.s);
      jointNodes.push(node);
      if (j.parent >= 0) jointNodes[j.parent]!.addChild(node);
      else scene.addChild(node);
      void i;
    });
    skin = doc.createSkin(sk.name).setInverseBindMatrices(doc.createAccessor().setType('MAT4').setArray(Float32Array.from(sk.inverseBind)).setBuffer(buffer));
    for (const n of jointNodes) skin.addJoint(n);
  }

  for (const mesh of model.meshes) {
    const position = doc.createAccessor().setType('VEC3').setArray(mesh.positions.slice()).setBuffer(buffer);
    const normal = doc.createAccessor().setType('VEC3').setArray(mesh.normals.slice()).setBuffer(buffer);
    const uv = mesh.uvs ? doc.createAccessor().setType('VEC2').setArray(mesh.uvs.slice()).setBuffer(buffer) : undefined;
    const color = mesh.colors ? doc.createAccessor().setType('VEC4').setArray(mesh.colors.slice()).setBuffer(buffer) : undefined;
    const joints = mesh.joints && sk ? doc.createAccessor().setType('VEC4').setArray(mesh.joints.slice()).setBuffer(buffer) : undefined;
    const weights = mesh.weights && sk ? doc.createAccessor().setType('VEC4').setArray(mesh.weights.slice()).setBuffer(buffer) : undefined;
    const gm = doc.createMesh(mesh.name);
    for (const sub of mesh.submeshes) {
      const prim = doc
        .createPrimitive()
        .setAttribute('POSITION', position)
        .setAttribute('NORMAL', normal)
        .setIndices(doc.createAccessor().setType('SCALAR').setArray(mesh.indices.slice(sub.start, sub.start + sub.count)).setBuffer(buffer));
      if (uv) prim.setAttribute('TEXCOORD_0', uv);
      if (color) prim.setAttribute('COLOR_0', color);
      if (joints && weights) prim.setAttribute('JOINTS_0', joints).setAttribute('WEIGHTS_0', weights);
      const mat = materials[sub.material];
      if (mat) prim.setMaterial(mat);
      gm.addPrimitive(prim);
    }
    const node = doc.createNode(mesh.name).setMesh(gm);
    if (skin && joints) node.setSkin(skin);
    scene.addChild(node);
  }

  for (const clip of model.clips) {
    const anim = doc.createAnimation(clip.name).setExtras({ loop: clip.loop, markers: clip.markers });
    for (const jt of clip.tracks) {
      const node = jointNodes[jt.joint];
      if (!node) continue;
      for (const [track, path, type] of [[jt.t, 'translation', 'VEC3'], [jt.r, 'rotation', 'VEC4'], [jt.s, 'scale', 'VEC3']] as const) {
        if (!track) continue;
        const sampler = doc
          .createAnimationSampler()
          .setInput(doc.createAccessor().setType('SCALAR').setArray(track.times.slice()).setBuffer(buffer))
          .setOutput(doc.createAccessor().setType(type).setArray(track.values.slice()).setBuffer(buffer))
          .setInterpolation('LINEAR');
        anim.addSampler(sampler).addChannel(doc.createAnimationChannel().setTargetNode(node).setTargetPath(path).setSampler(sampler));
      }
    }
  }
  return new NodeIO().writeBinary(doc);
}
