// Types for @dream/comfy (index.mjs). See the header of each .mjs file for the contracts.

export type Capability = 't2i' | 'edit' | 'rgba' | 'sfx' | 'music';
export type Tier = '12gb' | '16gb' | '24gb';
export type FileRole = 'unet' | 'clip' | 'clip1' | 'clip2' | 'vae' | 'ckpt';
export type AudioFormat = 'flac' | 'mp3' | 'mp3-128k';

/** A workflow in ComfyUI's API format: node key → { class_type, inputs } */
export type Graph = Record<string, { class_type: string; inputs: Record<string, unknown> }>;

export interface Licence {
  name: string | null;
  /** Where the licence text is */
  url: string | null;
  /** YYYY-MM-DD the text was read */
  checkedOn: string | null;
  commercial: 'ok' | 'restricted' | 'unchecked';
  territory: string | null;
  /** What the limits apply to: using the model, distributing it, its outputs … */
  appliesTo: string | null;
  note: string | null;
}

export interface PresetVariant {
  files: Partial<Record<FileRole, string>>;
  params: Record<string, unknown>;
  note?: string;
}

export interface Preset {
  capability: Capability;
  model: string;
  source: string;
  nodes: string[];
  params: Record<string, unknown>;
  /** Keyed by the lowest VRAM tier the variant is meant for */
  variants: Partial<Record<Tier, PresetVariant>>;
  licence: Licence;
}

export interface ResolvedVariant {
  tier: Tier;
  files: Partial<Record<FileRole, string>>;
  params: Record<string, any>;
  /** true when only a variant made for more VRAM exists */
  fallback: boolean;
  note?: string;
}

export const TIERS: Tier[];
export const CAPABILITIES: Capability[];
export const FILE_ROLES: Record<FileRole, { node: string; input: string; dir: string }>;
export const PRESETS: Record<string, Preset>;
export const DEFAULTS: Record<Capability, string | null>;
export function licenceCleared(licence: Licence | undefined | null): boolean;
export function presetsFor(capability: Capability, presets?: Record<string, Preset>): string[];
export function resolvePreset(capability: Capability, name?: string | null, options?: { presets?: Record<string, Preset>; defaults?: Partial<Record<Capability, string | null>> }): { name: string; preset: Preset };
export function tierOf(vramBytes: number): { tier: Tier; vramGb: number; below: boolean };
export function variantFor(preset: Preset, tier: Tier): ResolvedVariant;
export function presetDigest(preset: Preset): string;
export function modelsMarkdown(options?: { presets?: Record<string, Preset>; defaults?: Partial<Record<Capability, string | null>> }): string;

export const DEFAULT_URL: string;
export const BUSY_PATTERN: RegExp;
export class ComfyError extends Error {
  detail: unknown;
  constructor(message: string, detail?: unknown);
}
export function summarizeRejection(body: unknown): string;
export function summarizeExecutionError(status: unknown): string;

export interface OutputFile {
  node: string;
  kind: string;
  filename: string;
  subfolder?: string;
  type?: string;
}

export interface HistoryEntry {
  outputs?: Record<string, Record<string, unknown>>;
  status?: { completed?: boolean; status_str?: string; messages?: unknown[] };
}

export interface ClientOptions {
  /** ComfyUI address; default: COMFYUI_URL, then http://127.0.0.1:8188 */
  url?: string;
  clientId?: string;
  log?: (line: string) => void;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export interface Client {
  url: string;
  queue(graph: Graph): Promise<string>;
  wait(id: string, options?: { timeoutMs?: number; pollMs?: number; onTick?: (seconds: number) => void }): Promise<HistoryEntry>;
  /** queue + wait, retrying with back-off while VRAM is held by another job */
  run(graph: Graph, options?: { label?: string; retries?: number; backoffMs?: number; timeoutMs?: number; pollMs?: number }): Promise<HistoryEntry>;
  outputsOf(entry: HistoryEntry): OutputFile[];
  download(file: { filename: string; subfolder?: string; type?: string }): Promise<Buffer>;
  downloadTo(file: { filename: string; subfolder?: string; type?: string }, to: string): Promise<string>;
  /** Returns the name to give LoadImage / LoadAudio */
  upload(source: string | Uint8Array, name?: string): Promise<string>;
  free(): Promise<void>;
  objectInfo(): Promise<Record<string, any>>;
  nodeInfo(name: string): Promise<any | null>;
  systemStats(): Promise<any>;
}
export function createClient(options?: ClientOptions): Client;

export function buildTextToImage(variant: ResolvedVariant, input: { prompt: string; negative?: string; width?: number; height?: number; seed?: number; prefix?: string }): Graph;
export function buildImageEdit(variant: ResolvedVariant, input: { prompt: string; negative?: string; references: string[]; width?: number; height?: number; resolution?: number; seed?: number; prefix?: string }): Graph;
export function buildRemoveBackground(variant: ResolvedVariant, input: { image: string; instruction?: string; seed?: number; prefix?: string }): Graph;
export function buildTextToAudio(variant: ResolvedVariant, input: { prompt: string; negative?: string; seconds?: number; seed?: number; cfg?: number; format?: AudioFormat; prefix?: string }): Graph;
export function buildTextToMusic(variant: ResolvedVariant, input: { tags: string; lyrics?: string; seconds?: number; bpm?: number; keyscale?: string; timesignature?: string | number; language?: string; seed?: number; format?: AudioFormat; prefix?: string }): Graph;
/** Problems found when checking a graph against /object_info (empty = none) */
export function validateGraph(graph: Graph, objectInfo: Record<string, any>): string[];

export function decodePng(bytes: Uint8Array): { width: number; height: number; data: Uint8Array };
export function encodePng(image: { width: number; height: number; data: Uint8Array }): Buffer;
/** Text chunks of a PNG (tEXt, uncompressed iTXt): keyword → text. ComfyUI keeps the workflow under `prompt` */
export function readPngText(bytes: Uint8Array): Record<string, string>;
export function cleanAlpha(bytes: Uint8Array, threshold?: number): { bytes: Buffer; cleared: number; opaque: number };

/** Seeds used by the nodes of a workflow in API format */
export function seedsInGraph(graph: unknown): number[];
/** Seeds used to make an image, from <file>.gen.json (all generations) and the workflow inside the PNG (the last one); ascending, empty when unknown */
export function seedsBehind(file: string, bytes?: Uint8Array): number[];
/** The first seed from `seed` upwards that is not in `used` */
export function avoidSeeds(seed: number, used: Iterable<number>): number;

export interface DoctorRow {
  preset: string;
  model: string;
  variant: Tier;
  variantFallback: boolean;
  ready: boolean;
  missingNodes: string[];
  missingFiles: { role: FileRole; file: string; dir: string }[];
  licence: Licence['commercial'];
  canBeDefault: boolean;
  isDefault: boolean;
}
export interface DoctorReport {
  url: string | null;
  comfyui: string | null;
  device: { name: string; vramGb: number } | null;
  ramGb: number | null;
  tier: { detected: Tier; used: Tier; forced: boolean; belowLowest: boolean };
  capabilities: Record<Capability, DoctorRow[]>;
}
export function comboOptions(spec: unknown): string[] | null;
export function doctor(client: Pick<Client, 'systemStats' | 'objectInfo'> & { url?: string }, options?: { tier?: Tier; presets?: Record<string, Preset>; defaults?: Partial<Record<Capability, string | null>> }): Promise<DoctorReport>;
export function formatDoctor(report: DoctorReport): string;

/** What is written next to every output as <output>.gen.json */
export interface GenerationRecord {
  tool: '@dream/comfy';
  capability: Capability;
  preset: string;
  variant: Tier;
  tier: Tier;
  files: Partial<Record<FileRole, string>>;
  params: Record<string, unknown>;
  /** `seed` is the one that was used; `requestedSeed` is there when it had to be changed */
  inputs: Record<string, unknown>;
  references: { name: string; sha256: string; bytes: number }[];
  /** Seeds behind the reference images, all generations known */
  sourceSeeds?: number[];
  comfyui: string | null;
  licence: { commercial: Licence['commercial']; name: string | null };
  output: { file: string; bytes: number; sha256: string } | null;
  date: string;
}
export function sidecarPath(out: string): string;
export function makeRecord(r: {
  capability: Capability;
  preset: string;
  variant: ResolvedVariant;
  tier: Tier;
  inputs: Record<string, unknown>;
  references?: { name: string; sha256: string; bytes: number }[];
  sourceSeeds?: number[];
  comfyui: string | null;
  licence: Licence;
  output?: { file: string; bytes: number; sha256: string };
  date?: string;
}): GenerationRecord;

export interface Generated {
  bytes: Buffer;
  record: GenerationRecord;
  /** The local file written (when `out` was given) */
  file: string | null;
  remote: OutputFile;
}

export interface ComfyOptions {
  url?: string;
  /** Force a VRAM tier instead of detecting it (also: DREAM_COMFY_TIER) */
  tier?: Tier;
  clientId?: string;
  log?: (line: string) => void;
  client?: Client;
  presets?: Record<string, Preset>;
  defaults?: Partial<Record<Capability, string | null>>;
  now?: () => string;
}

interface Common {
  /** Preset name. Required while the capability has no default */
  preset?: string;
  /** Editing and background removal replace a seed that was already used to make an input image */
  seed?: number;
  /** Local path: the output is written there, with <out>.gen.json next to it */
  out?: string;
}

export interface Comfy {
  client: Client;
  environment(): Promise<{ comfyui: string | null; tier: Tier; detectedTier: Tier; vramGb: number }>;
  textToImage(o: Common & { prompt: string; negative?: string; width?: number; height?: number }): Promise<Generated>;
  editImage(o: Common & { prompt: string; negative?: string; references: string[]; width?: number; height?: number; resolution?: number }): Promise<Generated>;
  removeBackground(o: Common & { image: string; instruction?: string; alphaFloor?: number }): Promise<Generated>;
  textToAudio(o: Common & { prompt: string; negative?: string; seconds?: number; cfg?: number; format?: AudioFormat }): Promise<Generated>;
  textToMusic(o: Common & { tags: string; lyrics?: string; seconds?: number; bpm?: number; keyscale?: string; timesignature?: string | number; format?: AudioFormat }): Promise<Generated>;
  doctor(): Promise<DoctorReport>;
}
export function createComfy(options?: ComfyOptions): Comfy;
