// 真机：连到 USB 上的安卓手机里的 Chrome（adb + Chrome 的远程调试口），让截图和量帧时间的工具在手机的显卡上跑。
//
// 手机那边要做的（一次）：开发者选项里打开"USB 调试"，连上电脑后点"允许"；装着 Chrome；量的时候屏幕亮着。
// 电脑这边要有 adb（Android SDK 的 platform-tools）在 PATH 里，或者环境变量 ADB 指到它。多台手机时用 ANDROID_SERIAL 选一台。
//
// 做法：
//   adb forward tcp:<空闲口> localabstract:chrome_devtools_remote   手机 Chrome 的调试口接到电脑上，puppeteer 连它
//   adb reverse tcp:<P> tcp:<P>                                     手机上的 localhost:<P> 接回电脑的开发服务器
//     （页面在手机上按 http://localhost:<P>/ 打开：localhost 是安全上下文，WebGPU 才给用）
// 只开自己的标签页、用完关掉；不列、不读手机上别的标签页。收尾时把这两条转发撤掉。
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import puppeteer from 'puppeteer-core';

const ADB = process.env.ADB ?? 'adb';

/** 跑一条 adb 命令，返回标准输出（去掉回车）。失败抛错，错误里带 adb 自己的话 */
export function adb(args, { allowFail = false } = {}) {
  const serial = process.env.ANDROID_SERIAL;
  const r = spawnSync(ADB, serial ? ['-s', serial, ...args] : args, { encoding: 'utf8', windowsHide: true });
  if (r.error) {
    if (allowFail) return '';
    throw new Error(`跑不了 adb（${r.error.message}）：装 Android SDK 的 platform-tools 并放进 PATH，或者设环境变量 ADB`);
  }
  if (r.status !== 0 && !allowFail) throw new Error(`adb ${args.join(' ')} 失败：${(r.stderr || r.stdout).trim()}`);
  return (r.stdout ?? '').replace(/\r/g, '');
}

/** 连着的、已经授权的手机的序列号 */
export function listDevices() {
  const out = execFileSync(ADB, ['devices'], { encoding: 'utf8', windowsHide: true }).replace(/\r/g, '');
  const rows = out.split('\n').slice(1).map((l) => l.trim().split(/\s+/)).filter((c) => c.length >= 2);
  return { ready: rows.filter((c) => c[1] === 'device').map((c) => c[0]), other: rows.filter((c) => c[1] !== 'device').map((c) => `${c[0]}（${c[1]}）`) };
}

function prop(name) {
  return adb(['shell', 'getprop', name], { allowFail: true }).trim();
}

/** 电池温度（摄氏度）和系统报的发热档（0 = 正常 … 6 = 关机；读不到为 null） */
export function thermal() {
  const bat = adb(['shell', 'dumpsys', 'battery'], { allowFail: true });
  const t = /temperature:\s*(\d+)/.exec(bat);
  const level = /level:\s*(\d+)/.exec(bat);
  const th = adb(['shell', 'dumpsys', 'thermalservice'], { allowFail: true });
  const status = /Thermal Status:\s*(\d+)/.exec(th);
  return { batteryC: t ? Number(t[1]) / 10 : null, batteryLevel: level ? Number(level[1]) : null, status: status ? Number(status[1]) : null };
}

/**
 * 显卡此刻的主频（千赫）和它能到的最高主频。手机的显卡跟着负载调频：活少时降到很低的频率慢慢做，
 * 所以"显卡帧时间"在轻负载下偏大、不和活成正比——要比两种做法的开销，得连主频一起看（时间 × 主频 ÷ 最高主频 ≈ 满频时要的时间）。
 * 读得到的机器才有（Mali：/sys/devices/platform/*mali*；Adreno：/sys/class/kgsl/kgsl-3d0）；读不到返回 null
 */
const CLOCK_PROBE = [
  'for d in /sys/devices/platform/*mali*; do if [ -r $d/cur_freq ]; then echo "$d/cur_freq 1 $(cat $d/available_frequencies 2>/dev/null)"; exit; fi; done',
  'd=/sys/class/kgsl/kgsl-3d0; if [ -r $d/gpuclk ]; then echo "$d/gpuclk 0.001 $(cat $d/gpu_available_frequencies 2>/dev/null)"; exit; fi',
].join('; ');
let clockSource;
export function gpuClockSource() {
  if (clockSource !== undefined) return clockSource;
  const out = adb(['shell', CLOCK_PROBE], { allowFail: true }).trim().split(/\s+/);
  if (out.length < 2 || !out[0].startsWith('/')) return (clockSource = null);
  const scale = Number(out[1]); // 读出来的数 × scale = 千赫
  const avail = out.slice(2).map((x) => Number(x) * scale).filter((x) => x > 0);
  return (clockSource = { path: out[0], scale, maxKhz: avail.length ? Math.max(...avail) : null, minKhz: avail.length ? Math.min(...avail) : null });
}

/** 接下来 seconds 秒里每 0.1 秒读一次显卡主频，返回 { avgMhz, minMhz, maxMhz, topMhz（这块显卡的最高频）, n }；读不到为 null */
export function sampleGpuClock(seconds) {
  const src = gpuClockSource();
  if (src === null) return Promise.resolve(null);
  const n = Math.max(1, Math.round(seconds * 10));
  const serial = process.env.ANDROID_SERIAL;
  return new Promise((done) => {
    const child = spawn(ADB, [...(serial ? ['-s', serial] : []), 'shell', `i=0; while [ $i -lt ${n} ]; do cat ${src.path}; sleep 0.1; i=$((i+1)); done`], { windowsHide: true });
    let text = '';
    child.stdout.on('data', (d) => (text += d));
    child.on('error', () => done(null));
    child.on('close', () => {
      const v = text.split(/\s+/).map((x) => Number(x) * src.scale).filter((x) => x > 0);
      if (v.length === 0) return done(null);
      const mhz = (k) => Math.round(k / 100) / 10;
      done({ avgMhz: mhz(v.reduce((a, b) => a + b, 0) / v.length), minMhz: mhz(Math.min(...v)), maxMhz: mhz(Math.max(...v)), topMhz: src.maxKhz ? mhz(src.maxKhz) : null, n: v.length });
    });
  });
}

/** 这台手机是什么：写进每一份读数里（"哪台机器量的"） */
export function deviceInfo() {
  const size = /Physical size:\s*(\d+)x(\d+)/.exec(adb(['shell', 'wm', 'size'], { allowFail: true }));
  const fps = [...adb(['shell', 'dumpsys', 'display'], { allowFail: true }).matchAll(/fps=([\d.]+)/g)].map((m) => Math.round(Number(m[1])));
  const chrome = /versionName=(\S+)/.exec(adb(['shell', 'dumpsys', 'package', 'com.android.chrome'], { allowFail: true }));
  const mem = /MemTotal:\s*(\d+)/.exec(adb(['shell', 'cat', '/proc/meminfo'], { allowFail: true }));
  return {
    model: `${prop('ro.product.manufacturer')} ${prop('ro.product.model')}`.trim(),
    soc: `${prop('ro.soc.manufacturer')} ${prop('ro.soc.model')}`.trim(),
    android: prop('ro.build.version.release'),
    chrome: chrome ? chrome[1] : null,
    screen: size ? [Number(size[1]), Number(size[2])] : null,
    refreshRates: [...new Set(fps)].sort((a, b) => a - b),
    memoryGb: mem ? Math.round(Number(mem[1]) / 1024 / 1024) : null,
  };
}

/**
 * 屏幕朝向：'landscape' / 'portrait' 把自动旋转关掉、锁到这个朝向；返回一个把原来的设置放回去的函数。
 * 手机上的页面多半按横屏玩：竖着量和横着量画的像素不一样多
 */
export function lockRotation(to) {
  const auto = adb(['shell', 'settings', 'get', 'system', 'accelerometer_rotation'], { allowFail: true }).trim();
  const user = adb(['shell', 'settings', 'get', 'system', 'user_rotation'], { allowFail: true }).trim();
  adb(['shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0']);
  adb(['shell', 'settings', 'put', 'system', 'user_rotation', to === 'landscape' ? '1' : '0']);
  return () => {
    adb(['shell', 'settings', 'put', 'system', 'user_rotation', /^\d+$/.test(user) ? user : '0'], { allowFail: true });
    adb(['shell', 'settings', 'put', 'system', 'accelerometer_rotation', /^\d+$/.test(auto) ? auto : '1'], { allowFail: true });
  };
}

/**
 * 连上手机里的 Chrome。返回 { browser, info, reverse(port), close() }：
 *   reverse(port)  手机上的 localhost:port → 电脑的 127.0.0.1:port（给开发服务器用）
 *   close()        断开（不关手机上的 Chrome）、撤掉转发
 */
export async function connectDevice() {
  const { ready, other } = listDevices();
  const serial = process.env.ANDROID_SERIAL;
  if (ready.length === 0) throw new Error(`没有连着的手机${other.length ? `（有但用不了：${other.join('、')}——在手机上点"允许 USB 调试"）` : '：打开 USB 调试、接上数据线'}`);
  if (ready.length > 1 && !serial) throw new Error(`连着 ${ready.length} 台手机：用环境变量 ANDROID_SERIAL 选一台（${ready.join('、')}）`);

  // Chrome 没开着就没有调试口：先把它叫起来
  const socket = () => adb(['shell', 'cat', '/proc/net/unix'], { allowFail: true }).includes('@chrome_devtools_remote');
  if (!socket()) {
    adb(['shell', 'am', 'start', '-n', 'com.android.chrome/com.google.android.apps.chrome.Main', '-a', 'android.intent.action.VIEW', '-d', 'about:blank'], { allowFail: true });
    for (let i = 0; i < 20 && !socket(); i++) await new Promise((r) => setTimeout(r, 250));
    if (!socket()) throw new Error('手机上的 Chrome 没有调试口：确认装了 Chrome、屏幕没锁');
  }
  const port = Number(adb(['forward', 'tcp:0', 'localabstract:chrome_devtools_remote']).trim());
  const reversed = [];
  let browser;
  try {
    browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${port}`, defaultViewport: null });
  } catch (e) {
    adb(['forward', '--remove', `tcp:${port}`], { allowFail: true });
    throw new Error(`连不上手机里的 Chrome：${e.message}`);
  }
  return {
    browser,
    info: deviceInfo(),
    reverse(p) {
      adb(['reverse', `tcp:${p}`, `tcp:${p}`]);
      reversed.push(p);
    },
    async close() {
      await browser.disconnect();
      for (const p of reversed) adb(['reverse', '--remove', `tcp:${p}`], { allowFail: true });
      adb(['forward', '--remove', `tcp:${port}`], { allowFail: true });
    },
  };
}

/** 整块屏幕的截图（含系统栏、浏览器的地址栏、刘海旁边的空）：看页面在真屏幕上占了哪一块用 */
export function screencap() {
  const serial = process.env.ANDROID_SERIAL;
  return execFileSync(ADB, [...(serial ? ['-s', serial] : []), 'exec-out', 'screencap', '-p'], { maxBuffer: 64 * 1024 * 1024, windowsHide: true });
}
