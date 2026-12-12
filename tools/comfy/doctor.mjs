// 环境自检：这台 ComfyUI 上，每种能力的每个预设是不是就绪——节点在不在、权重文件在不在、显存是哪一档、会用哪个变体。
// 只读 /system_stats 和 /object_info（权重文件在不在，看加载节点下拉框里有没有它），不跑任何生成。
import { CAPABILITIES, DEFAULTS, FILE_ROLES, PRESETS, TIERS, licenceCleared, presetsFor, tierOf, variantFor } from './registry.mjs';

/** 一个输入的可选值（下拉框）：老格式是数组，新格式是 ['COMBO', { options }] */
export function comboOptions(spec) {
  if (Array.isArray(spec?.[0])) return spec[0];
  if (spec?.[0] === 'COMBO' && Array.isArray(spec[1]?.options)) return spec[1].options;
  return null;
}

/**
 * @param {{ systemStats: () => Promise<any>, objectInfo: () => Promise<any>, url?: string }} client
 * @param {{ tier?: string, presets?: object, defaults?: object }} [options] tier 写了就按它算（不看显存）
 */
export async function doctor(client, options = {}) {
  const presets = options.presets ?? PRESETS;
  const defaults = options.defaults ?? DEFAULTS;
  const stats = await client.systemStats();
  const info = await client.objectInfo();
  const device = stats.devices?.[0] ?? null;
  const detected = tierOf(device?.vram_total ?? 0);
  if (options.tier && !TIERS.includes(options.tier)) throw new Error(`unknown VRAM tier "${options.tier}" (known: ${TIERS.join(', ')})`);
  const tier = options.tier ?? detected.tier;
  const report = {
    url: client.url ?? null,
    comfyui: stats.system?.comfyui_version ?? null,
    device: device ? { name: String(device.name ?? '').replace(/\s*:\s*\w+$/, ''), vramGb: detected.vramGb } : null,
    ramGb: stats.system?.ram_total ? Math.round(stats.system.ram_total / 1024 ** 3) : null,
    tier: { detected: detected.tier, used: tier, forced: Boolean(options.tier), belowLowest: detected.below },
    capabilities: {},
  };
  for (const cap of CAPABILITIES) {
    report.capabilities[cap] = presetsFor(cap, presets).map((name) => {
      const preset = presets[name];
      const variant = variantFor(preset, tier);
      const missingNodes = preset.nodes.filter((n) => !info[n]);
      const missingFiles = [];
      for (const [role, file] of Object.entries(variant.files)) {
        const where = FILE_ROLES[role];
        const options_ = comboOptions(info[where.node]?.input?.required?.[where.input]);
        if (!options_ || !options_.includes(file)) missingFiles.push({ role, file, dir: where.dir });
      }
      return {
        preset: name,
        model: preset.model,
        variant: variant.tier,
        variantFallback: variant.fallback,
        ready: missingNodes.length === 0 && missingFiles.length === 0,
        missingNodes,
        missingFiles,
        licence: preset.licence.commercial,
        canBeDefault: licenceCleared(preset.licence),
        isDefault: defaults[cap] === name,
      };
    });
  }
  return report;
}

/** 给人看的一段文字 */
export function formatDoctor(report) {
  const lines = [];
  lines.push(`ComfyUI ${report.comfyui ?? '?'} at ${report.url ?? '?'}`);
  lines.push(`GPU: ${report.device ? `${report.device.name}, ${report.device.vramGb} GB VRAM` : 'none reported'}; RAM ${report.ramGb ?? '?'} GB`);
  lines.push(`VRAM tier: ${report.tier.used}${report.tier.forced ? ` (forced; detected ${report.tier.detected})` : ' (detected)'}${report.tier.belowLowest ? ' — below the lowest tier these presets were tried on' : ''}`);
  for (const [cap, rows] of Object.entries(report.capabilities)) {
    lines.push('');
    lines.push(`${cap}${rows.some((r) => r.isDefault) ? '' : '  (no default: name the preset)'}`);
    for (const r of rows) {
      lines.push(`  ${r.ready ? 'ready  ' : 'MISSING'}  ${r.preset}  [${r.variant} variant${r.variantFallback ? ', made for more VRAM than this machine has' : ''}]  licence: ${r.licence}${r.isDefault ? '  (default)' : ''}`);
      for (const n of r.missingNodes) lines.push(`           node not installed: ${n}`);
      for (const f of r.missingFiles) lines.push(`           weight file not found: models/${f.dir}/${f.file}`);
    }
  }
  return lines.join('\n');
}
