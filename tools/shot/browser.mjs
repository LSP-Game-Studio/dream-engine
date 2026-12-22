// 截图和量帧时间的工具共用的：拿一个能打开页面的浏览器——本机的无头 Chrome / Edge，或者 USB 上的手机里的 Chrome（--device），
// 或者另一台机器上的 Chrome（环境变量 SHOT_REMOTE，见 remote.mjs）。
// 返回 { page, device, origin(port), close() }：
//   device        手机的信息（本机时为 null）
//   origin(port)  开发服务器在这个浏览器里的地址：本机 http://127.0.0.1:port；手机上 http://localhost:port（并把这个口接回电脑）；要 await（远程要等隧道通）
import { existsSync } from 'node:fs';
import puppeteer from 'puppeteer-core';
import { connectDevice, lockRotation } from './device.mjs';
import { launchRemote, remoteHost } from './remote.mjs';

export function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error('找不到 Chrome 或 Edge，请设置环境变量 CHROME_PATH');
  return found;
}

/**
 * o.device   true = 用手机；o.rotate 'landscape' | 'portrait' 锁朝向（用完放回去）
 * 本机时：o.width / o.height / o.scaleFactor / o.mobile（按手机横屏的视口）/ o.headed
 */
export async function openBrowser(o) {
  if (o.device) {
    const dev = await connectDevice();
    const restore = o.rotate ? lockRotation(o.rotate) : null;
    // 转屏要一会儿才生效：不等的话页面按旧朝向量画布
    if (restore) await new Promise((r) => setTimeout(r, 800));
    const page = await dev.browser.newPage();
    return {
      page,
      device: dev.info,
      origin(port) {
        dev.reverse(port);
        return `http://localhost:${port}`;
      },
      async close() {
        await page.close().catch(() => {});
        restore?.();
        await dev.close();
      },
    };
  }
  const viewport = { width: o.width, height: o.height, deviceScaleFactor: o.scaleFactor ?? 1, ...(o.mobile ? { isMobile: true, hasTouch: true, isLandscape: true } : {}) };
  const { browser, origin, close } = await launchBrowser({ headed: o.headed, args: [`--window-size=${o.width},${o.height}`], defaultViewport: viewport });
  const page = await browser.newPage();
  await page.setViewport(viewport);
  return { page, device: null, origin, close };
}

/**
 * 只要浏览器、页面自己开的脚本（游戏的验收）用：{ browser, origin(port), close() }。
 * 给了 SHOT_REMOTE 就开在那台机器上；origin 要 await——远程时它把这边的端口接过去
 */
export async function launchBrowser({ headed = false, args = [], defaultViewport } = {}) {
  if (remoteHost() && !headed) {
    const r = await launchRemote({ args, defaultViewport });
    return { browser: r.browser, origin: async (port) => (await r.reverse(port), `http://127.0.0.1:${port}`), close: () => r.close() };
  }
  const browser = await puppeteer.launch({
    executablePath: findBrowser(),
    headless: !headed,
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--disable-gpu-sandbox', ...args],
    defaultViewport,
  });
  return { browser, origin: async (port) => `http://127.0.0.1:${port}`, close: () => browser.close() };
}
