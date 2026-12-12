# Basis Universal 编码器（第三方，原样带进来）

资产工具把贴图压成 KTX2 用（`src/ktx2.ts`）。只在 Node 里跑，不进游戏的包。

- 来源：<https://github.com/BinomialLLC/basis_universal>，标签 `v2_50`，`webgl/encoder/build/`
- 许可：Apache License 2.0（旁边的 `LICENSE`）
- 文件：
  - `basis_encoder.wasm` 原样（sha256 `48d4e39ccaa1e290a17d00c13b353a728227bb439108d5e6c944fe6ab80552db`）
  - `basis_encoder.cjs` 原样的 `basis_encoder.js`，只改了扩展名（sha256 `d225ce1e7012609bcfbe338351c8778d95eb1c19d404314d513b2b2df94a6ffb`）

转码器（解 KTX2）在 `packages/engine/vendor/basis/`，换版本时两边一起换。
