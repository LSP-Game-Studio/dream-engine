// 量帧时间：打开一页，热身几秒，再采几秒，出一份读数（JSON）。本机的无头浏览器或者 USB 上的手机（--device，见 device.mjs）。
//
// 用法：
//   node tools/shot/perf.mjs --app gallery --path "/?page=crowd&n=300" --device --rotate landscape --label crowd300
//   node tools/shot/perf.mjs --url https://example.web.app/?stress=120 --device
//   node tools/shot/perf.mjs --url "http://127.0.0.1:5199/?demo=x" --device      （电脑上已经起着的服务：自动接到手机上）
//   可选：--options <JSON>（盖在页面建渲染器的选项上面，比如 {"samples":1,"passTiming":true}：不改游戏的代码对比两套选项）
//         --eval "<在页面里跑的一段 JS>"（就绪之后、热身之前；拆开销时关掉某一样用）
//         --after "<求值的 JS>"（采完之后；结果放进读数的 extra——游戏自己的读数）
//         --warmup 3（秒） --seconds 10 --out tools/shot/out/perf/<label>.json --shot <png>（采完截一张） --size 1600x900（本机）
//         --cool 34（手机：电池温度高于这个数先等它凉下来，最多等 --cool-wait 120 秒；发热降频时量出来的数不能和凉的时候比）
//         --profile（采样的那几秒同时抓一份 CPU 剖析：读数里多一项 longFrames——拖了的那些帧里主线程在跑什么，
//                    按函数自己的时间和按"从哪个顶层调用进来"各排一遍；整份剖析存成 <label>.cpuprofile，浏览器的开发者工具能打开。
//                    渲染器的 cpuMs 很小、帧间隔却有上百毫秒的长帧时用：时间花在 render() 之外，这一项说是谁）
//
// 量什么：
//   帧间隔    页面里每个 requestAnimationFrame 的时间戳之差——屏幕实际多久换一帧。给 p50 / p95 / p99 / 最长，和"拖了的帧"的比例
//             （间隔 > 1.5 个刷新周期；刷新周期取最快那一成帧的间隔）
//   渲染器的读数   页面按约定给了 window.__stats = () => renderer.stats 才有：cpuMs（render() 在 CPU 上花的）、gpuSampleMs（显卡帧时间，
//             要 timestamp-query）、绘制次数、实例、三角形……
//   手机      电池温度和系统的发热档，采之前、采之后各读一次；显卡的主频（读得到的机器）——手机的显卡跟着负载调频，
//             活少时降频慢慢做，显卡帧时间不和活成正比；gpuAtTopMs 是折到最高主频的时间，比开销看它
// 无头浏览器里的帧间隔和显卡时间不代表真机；CPU 那几项可以比。读数里写着是哪台机器、画布多大。
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createServer } from 'vite';
import { openBrowser } from './browser.mjs';
import { sampleGpuClock, screencap, thermal } from './device.mjs';
import { configLoaderOf, hostRoot } from './root.mjs';

const root = hostRoot();

function parseArgs(argv) {
  const args = { app: process.env.SHOT_APP ?? 'web', path: '/', warmup: '3', seconds: '10', 'timeout-ms': '60000', size: '1600x900', 'cool-wait': '120' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) args[a.slice(2)] = 'true';
    else {
      args[a.slice(2)] = next;
      i++;
    }
  }
  return args;
}

/**
 * 拖了的帧里主线程在跑什么。profile = CDP 的 Profiler.stop 给的剖析（节点树 + 每个样本落在哪个节点 + 样本之间隔了多久），
 * at = 剖析开始那一刻页面的 performance.now()（毫秒），t = 每个动画帧的时间戳，period = 刷新周期。
 * 返回：拖了几帧、一共多少毫秒；这些帧里按函数自己的时间排的前几名（self），按"(root) 下面第一层有名字的调用"排的前几名（entry）
 */
function longFrameReport(profile, at, t, period) {
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const nameOf = (n) => {
    const f = n.callFrame;
    const file = (f.url || '').split('/').pop().split('?')[0];
    return `${f.functionName || '(匿名)'}${file ? ` ${file}:${f.lineNumber + 1}` : ''}`;
  };
  const idle = (n) => n.callFrame.functionName === '(idle)' || n.callFrame.functionName === '(program)' || n.callFrame.functionName === '(root)';
  // 顶层入口：从这个节点往上走到 (root) 之前的最后一个节点
  const entryOf = (id) => {
    let cur = id;
    for (;;) {
      const up = parent.get(cur);
      if (up === undefined || nodes.get(up).callFrame.functionName === '(root)') return cur;
      cur = up;
    }
  };
  // 拖了的帧的时间段（剖析的时钟，微秒）
  const off = profile.startTime - at * 1000;
  const spans = [];
  for (let i = 1; i < t.length; i++) if (t[i] - t[i - 1] > period * 1.5) spans.push([t[i - 1] * 1000 + off, t[i] * 1000 + off]);
  const self = new Map();
  const entry = new Map();
  let ts = profile.startTime;
  let k = 0;
  let busy = 0;
  const busyOf = new Float64Array(spans.length);
  for (let i = 0; i < profile.samples.length; i++) {
    const dt = profile.timeDeltas[i] ?? 0;
    ts += dt;
    while (k < spans.length && spans[k][1] < ts) k++;
    if (k >= spans.length) break;
    if (ts < spans[k][0]) continue;
    const n = nodes.get(profile.samples[i]);
    if (!n || idle(n)) continue;
    busy += dt;
    busyOf[k] += dt;
    self.set(n.id, (self.get(n.id) ?? 0) + dt);
    const e = entryOf(n.id);
    entry.set(e, (entry.get(e) ?? 0) + dt);
  }
  const top = (m) =>
    [...m]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([id, us]) => ({ ms: Math.round(us / 100) / 10, fn: nameOf(nodes.get(id)) }));
  return {
    frames: spans.length,
    // 每个拖了的帧：从页面的 performance.now() 的哪一毫秒开始、多长、其中主线程在忙多久（和页面自己记的事件对时间用）。
    // busyMs 远小于 ms 的那些，时间不在 JS 里：显卡那一帧画久了错过了刷新，或者浏览器、系统在忙
    spans: spans.map((s, i) => ({ at: Math.round((s[0] - off) / 100) / 10, ms: Math.round((s[1] - s[0]) / 100) / 10, busyMs: Math.round(busyOf[i] / 100) / 10 })),
    totalMs: Math.round(spans.reduce((a, s) => a + (s[1] - s[0]), 0) / 100) / 10,
    busyMs: Math.round(busy / 100) / 10,
    self: top(self),
    entry: top(entry),
  };
}

/** 页面里的采样器：每个动画帧记一笔。数组先开够，采的时候不分配 */
function sampler() {
  const CAP = 20000;
  const P = { on: false, n: 0, t: new Float64Array(CAP), cpu: new Float32Array(CAP), gpu: [], gpuN: -1, last: null, hasStats: false, pass: {}, passN: 0 };
  window.__perf = P;
  const tick = (now) => {
    if (P.on && P.n < CAP) {
      P.t[P.n] = now;
      const s = typeof window.__stats === 'function' ? window.__stats() : null;
      if (s) {
        P.hasStats = true;
        P.cpu[P.n] = s.cpuMs;
        if (s.gpuSamples !== P.gpuN && s.gpuSampleMs != null) {
          P.gpuN = s.gpuSamples;
          P.gpu.push(s.gpuSampleMs);
          if (s.gpuPassMs) {
            for (const k in s.gpuPassMs) P.pass[k] = (P.pass[k] ?? 0) + s.gpuPassMs[k];
            P.passN++;
          }
        }
        P.last = s;
      }
      P.n++;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function summary(values) {
  if (values.length === 0) return null;
  const v = [...values].sort((a, b) => a - b);
  const at = (q) => v[Math.min(v.length - 1, Math.floor(q * v.length))];
  const r = (x) => Math.round(x * 1000) / 1000;
  return { avg: r(v.reduce((a, b) => a + b, 0) / v.length), p50: r(at(0.5)), p95: r(at(0.95)), p99: r(at(0.99)), max: r(v[v.length - 1]), n: v.length };
}

const args = parseArgs(process.argv.slice(2));
const device = args.device === 'true';
const [width, height] = args.size.split('x').map(Number);
const label = args.label ?? (device ? 'device' : 'local');
const out = resolve(root, args.out ?? `tools/shot/out/perf/${label}.json`);
if (!args.url && !existsSync(join(root, 'apps', args.app, 'index.html'))) {
  const apps = existsSync(join(root, 'apps')) ? readdirSync(join(root, 'apps')).filter((n) => existsSync(join(root, 'apps', n, 'index.html'))) : [];
  console.error(`没有这个应用：apps/${args.app}。现有：${apps.join('、') || '（无）'}`);
  process.exit(1);
}
mkdirSync(dirname(out), { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server = null;
let target = null;
let exitCode = 0;
const result = { label, url: null, device: null, ready: false, error: null, console: [] };
try {
  target = await openBrowser({ device, rotate: args.rotate, width, height, headed: args.headed === 'true' });
  result.device = target.device ?? 'local headless';
  let url = args.url;
  if (!url) {
    // 不看文件：别处的改动不该让页面在采的中途重载
    server = await createServer({ root: join(root, 'apps', args.app), logLevel: 'error', server: { port: 0, host: '127.0.0.1', hmr: false, watch: null }, ...configLoaderOf(join(root, 'apps', args.app)) });
    await server.listen();
    url = `${await target.origin(server.httpServer.address().port)}${args.path}`;
  }
  else if (device) {
    // 地址指着电脑上的服务（游戏自己起的开发服务器）：把那个口接到手机上，并改成 localhost（安全上下文，WebGPU 才给用）
    const u = new URL(url);
    if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') {
      u.hostname = 'localhost';
      url = `${await target.origin(Number(u.port || 80))}${u.pathname}${u.search}`;
    }
  }
  result.url = url;

  // 手机太热先等：降了频的数和凉的时候的数放在一起比没有意义
  if (device && args.cool !== undefined) {
    const limit = Number(args.cool);
    const until = Date.now() + Number(args['cool-wait']) * 1000;
    while ((thermal().batteryC ?? 0) > limit && Date.now() < until) await sleep(5000);
  }

  const page = target.page;
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warn' || m.type() === 'warning') result.console.push(`[${m.type()}] ${m.text()}`.slice(0, 400));
  });
  page.on('pageerror', (e) => result.console.push(`[pageerror] ${e.message}`.slice(0, 400)));
  await page.evaluateOnNewDocument(sampler);
  // --options：盖在页面建渲染器时的选项上面（Renderer.create 读 window.__rendererOptions）——同一个场景对比两套选项
  if (args.options !== undefined) {
    const over = JSON.parse(args.options);
    result.options = over;
    await page.evaluateOnNewDocument((o) => {
      window.__rendererOptions = o;
    }, over);
  }
  const t0 = Date.now();
  await page.goto(url, { waitUntil: 'load', timeout: Number(args['timeout-ms']) });
  await page.waitForFunction('window.__ready === true || typeof window.__error === "string"', { timeout: Number(args['timeout-ms']) });
  result.ready = await page.evaluate('window.__ready === true');
  result.error = await page.evaluate('window.__error ?? null');
  result.readyMs = Date.now() - t0;
  if (!result.ready) exitCode = 2;
  else {
    // --eval：页面就绪之后、热身之前在页面里跑一段（关掉某一样再量："window.__renderer.outline.mode = 'none'"）
    if (args.eval !== undefined) await page.evaluate(args.eval);
    await sleep(Number(args.warmup) * 1000);
    const before = device ? thermal() : null;
    await page.evaluate(() => {
      const P = window.__perf;
      P.n = 0;
      P.gpu.length = 0;
      P.pass = {};
      P.passN = 0;
      P.on = true;
    });
    // --profile：采样期间抓 CPU 剖析。剖析的时间是 V8 的单调时钟（微秒），和页面的 performance.now() 差一个固定的数：开始的那一刻对一次表
    let cdp = null;
    let profileAt = 0;
    if (args.profile === 'true') {
      cdp = await page.createCDPSession();
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
      await cdp.send('Profiler.start');
      profileAt = await page.evaluate('performance.now()');
    }
    const clockRun = device ? sampleGpuClock(Number(args.seconds)) : null;
    await sleep(Number(args.seconds) * 1000);
    const profile = cdp ? (await cdp.send('Profiler.stop')).profile : null;
    const raw = await page.evaluate(() => {
      const P = window.__perf;
      P.on = false;
      const c = document.querySelector('canvas');
      const last = P.last;
      const counts = {};
      // 最后一帧的读数里是数的那几项（绘制次数、实例、三角形……）原样带上
      if (last) for (const k of Object.keys(last)) if (typeof last[k] === 'number' && k !== 'cpuMs' && k !== 'gpuMs' && k !== 'gpuSampleMs' && k !== 'gpuSamples') counts[k] = last[k];
      return {
        t: Array.from(P.t.subarray(0, P.n)),
        cpu: P.hasStats ? Array.from(P.cpu.subarray(0, P.n)) : [],
        gpu: P.gpu.slice(),
        pass: P.passN > 0 ? Object.fromEntries(Object.entries(P.pass).map(([k, v]) => [k, Math.round((v / P.passN) * 1000) / 1000])) : null,
        hasStats: P.hasStats,
        counts,
        canvas: c ? [c.width, c.height] : null,
        css: [innerWidth, innerHeight],
        dpr: devicePixelRatio,
        heapMb: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
      };
    });
    const after = device ? thermal() : null;
    // --after：采完之后在页面里求一个值（游戏自己的读数，比如 "window.__game.perf()"），原样放进读数的 extra
    const extra = args.after !== undefined ? await page.evaluate(args.after).catch((e) => ({ error: String(e) })) : undefined;
    const clock = clockRun ? await clockRun : null;
    const dt = [];
    for (let i = 1; i < raw.t.length; i++) dt.push(raw.t[i] - raw.t[i - 1]);
    const sorted = [...dt].sort((a, b) => a - b);
    // 刷新周期：最快那一成帧的间隔的中位数（屏幕给得出的最短间隔）
    const period = sorted.length ? sorted[Math.floor(sorted.length * 0.05)] : 0;
    const total = raw.t.length > 1 ? raw.t[raw.t.length - 1] - raw.t[0] : 0;
    Object.assign(result, {
      canvas: raw.canvas,
      css: raw.css,
      dpr: raw.dpr,
      seconds: Math.round(total) / 1000,
      frames: dt.length,
      fps: total > 0 ? Math.round((dt.length / total) * 100000) / 100 : 0,
      refreshHz: period > 0 ? Math.round(1000 / period) : null,
      late: dt.length ? Math.round((dt.filter((x) => x > period * 1.5).length / dt.length) * 10000) / 100 : null, // 拖了的帧 %
      frameMs: summary(dt),
      cpuMs: raw.hasStats ? summary(raw.cpu) : null,
      gpuMs: summary(raw.gpu),
      // 手机的显卡跟着负载调频：gpuAtTopMs = 平均显卡帧时间 × 平均主频 ÷ 最高主频 ≈ 满频时要的时间，比两种做法的开销看它
      gpuClock: clock,
      // 各遍的显卡时间（平均，毫秒；页面开了 passTiming 才有）。各遍加起来是整帧
      gpuPassMs: raw.pass,
      gpuAtTopMs: clock && clock.topMhz && raw.gpu.length ? Math.round((raw.gpu.reduce((a, b) => a + b, 0) / raw.gpu.length) * (clock.avgMhz / clock.topMhz) * 1000) / 1000 : null,
      counts: raw.hasStats ? raw.counts : null,
      heapMb: raw.heapMb,
      thermal: device ? { before, after } : null,
      ...(extra !== undefined ? { extra } : {}),
    });
    if (!raw.hasStats) result.note = '页面没给 window.__stats：只有帧间隔，没有渲染器的读数';
    if (profile) {
      const file = out.replace(/\.json$/, '.cpuprofile');
      writeFileSync(file, JSON.stringify(profile));
      result.longFrames = { profile: file, ...longFrameReport(profile, profileAt, raw.t, period) };
    }
    if (args.shot) {
      const png = resolve(root, args.shot);
      mkdirSync(dirname(png), { recursive: true });
      if (args.screen === 'true' && device) writeFileSync(png, screencap());
      else await page.screenshot({ path: png });
      result.shot = png;
    }
  }
} catch (e) {
  result.error = String(e.message ?? e);
  exitCode = 1;
} finally {
  await target?.close().catch(() => {});
  await server?.close();
}
writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
// 终端里给一行人看的，完整的在文件里
const f = result.frameMs;
if (f) {
  console.log(
    `${label}：${result.fps} 帧/秒（屏幕 ${result.refreshHz} 赫兹，拖了的帧 ${result.late}%）· 帧间隔 p50 ${f.p50} / p95 ${f.p95} / p99 ${f.p99} / 最长 ${f.max} 毫秒` +
      (result.cpuMs ? ` · CPU ${result.cpuMs.avg}（p95 ${result.cpuMs.p95}）` : '') +
      (result.gpuMs ? ` · 显卡 ${result.gpuMs.avg}（p95 ${result.gpuMs.p95}）` : '') +
      (result.gpuClock ? `，主频 ${result.gpuClock.avgMhz}/${result.gpuClock.topMhz} 兆赫，折到满频 ${result.gpuAtTopMs}` : '') +
      ` · 画布 ${result.canvas?.join('×')}` +
      (result.thermal ? ` · 电池 ${result.thermal.before.batteryC}→${result.thermal.after.batteryC}°C 发热档 ${result.thermal.after.status}` : ''),
  );
}
if (result.longFrames) {
  const L = result.longFrames;
  console.log(`拖了的帧 ${L.frames} 个，共 ${L.totalMs} 毫秒，其中主线程在忙 ${L.busyMs} 毫秒。自己花时间最多的：`);
  for (const x of L.self.slice(0, 8)) console.log(`  ${String(x.ms).padStart(7)} 毫秒  ${x.fn}`);
  console.log('从哪个入口进来的：');
  for (const x of L.entry.slice(0, 5)) console.log(`  ${String(x.ms).padStart(7)} 毫秒  ${x.fn}`);
}
console.log(JSON.stringify({ out, ready: result.ready, error: result.error, console: result.console }, null, 2));
process.exit(exitCode);
