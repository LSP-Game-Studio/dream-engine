# Basis Universal 转码器（第三方，原样带进来）

KTX2 贴图在设备上转成显卡的块格式用（`src/texworker.ts` 的 ktx2 那一路；Node 里资产工具解贴图也用它）。

- 来源：<https://github.com/BinomialLLC/basis_universal>，标签 `v2_50`，`webgl/transcoder/build/`
- 许可：Apache License 2.0（旁边的 `LICENSE`）
- 文件：
  - `basis_transcoder.wasm` 原样（sha256 `a0f65d4a30ecb3269d01ead7d0a3477d2b0208146d083625a90623f473f6c139`）
  - `basis_transcoder.cjs` 原样的 `basis_transcoder.js`，只改了扩展名（Node 里按 CommonJS 载；sha256 `720dd9bd09c7cada6d87f1b7b70cec713df04da88cd641ac3212559353834dc8`）
  - `basis_transcoder.mjs` 同一份文件末尾多一行 `export default BASIS;`（浏览器的模块线程里 import 用）
  - `basis_transcoder.d.mts` 我们用到的那几个接口的类型（自己写的）

换版本：三个文件一起换，`.mjs` 重新生成（原文件 + 那一行），更新上面的标签和校验值，跑 `pnpm check` 和陈列页 `?page=model` 看一张 KTX2 贴图的模型。
