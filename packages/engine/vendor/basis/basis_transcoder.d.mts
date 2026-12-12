// Basis Universal 转码器里我们用到的那几个接口（官方的 JS 没有类型）
export interface BasisKtx2File {
  isValid(): boolean;
  getWidth(): number;
  getHeight(): number;
  getLevels(): number;
  getBlockWidth(): number;
  getBlockHeight(): number;
  getHasAlpha(): boolean;
  isSRGB(): boolean;
  isETC1S(): boolean;
  isUASTC(): boolean;
  isXUASTC_LDR(): boolean;
  startTranscoding(): boolean;
  getImageTranscodedSizeInBytes(level: number, layer: number, face: number, format: number): number;
  transcodeImage(dst: Uint8Array, level: number, layer: number, face: number, format: number, getAlphaForOpaqueFormats: number, channel0: number, channel1: number): boolean;
  close(): void;
  delete(): void;
}
export interface BasisModule {
  initializeBasis(): void;
  KTX2File: new (data: Uint8Array) => BasisKtx2File;
}
declare const BASIS: (options?: { wasmBinary?: ArrayBufferLike | Uint8Array; locateFile?: (path: string) => string }) => Promise<BasisModule>;
export default BASIS;
