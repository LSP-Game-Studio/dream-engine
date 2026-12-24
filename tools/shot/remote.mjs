// 在另一台机器上渲染：这边照常起开发服务器、跑脚本，浏览器开在远程那台（Linux，有显卡），经 SSH 连过去。
// 用法：设环境变量 SHOT_REMOTE=<ssh 主机名>，shot / sheet / perf 和用 launchBrowser 的验收脚本就都换到那边画。
//   SHOT_REMOTE_CHROME  那边 Chrome 的路径（缺省 google-chrome）
//   SHOT_REMOTE_FLAGS   另加的启动参数（空格隔开）
// 约定：
//   - 免密登录（BatchMode）；那边不用装 Node，也不改那边的任何设置
//   - 那边的浏览器只能访问 127.0.0.1（别的地址都走一个不存在的代理）：页面从这边经隧道送过去
//   - 没有桌面、当前用户又进不了 render 组的机器上，合成器显示不出 WebGPU 的画布（截图里是一块白），但画布自己读得出来：
//     newPage() 给的页面，screenshot() 前先把每张画布读成图片垫上去，截完撤掉
//   - 浏览器的命活在这条 SSH 连接上：这边正常关掉、报错退出、断线，那边都会收掉进程和临时目录
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import puppeteer from 'puppeteer-core';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () =>
  new Promise((ok, no) => {
    const s = createServer();
    s.on('error', no);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

/** 要不要在远程画：给了主机名就要 */
export const remoteHost = () => process.env.SHOT_REMOTE || null;

/** 在页面里跑：把每张看得见的画布读成图片，原位垫在它上面。要在画完一帧的同一个任务里读，所以排在页面自己的帧回调后面 */
async function coverCanvases() {
  for (const cv of document.querySelectorAll('canvas')) {
    const box = cv.getBoundingClientRect(), css = getComputedStyle(cv);
    if (!cv.isConnected || box.width < 1 || box.height < 1 || css.visibility === 'hidden' || css.display === 'none') continue;
    const blob = await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(() => cv.toBlob(ok))));
    if (!blob) continue;
    const img = new Image();
    img.dataset.shotCover = '1';
    img.src = URL.createObjectURL(blob);
    await img.decode();
    // 跟画布用同一种定位、插在它后面：叠在画布上的界面还在上面
    Object.assign(img.style, { position: 'fixed', left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`, margin: '0', zIndex: css.zIndex, opacity: css.opacity, pointerEvents: 'none', maxWidth: 'none' });
    cv.after(img);
  }
}

/** 起远程浏览器。返回 { browser, reverse(port), close() }：reverse 把这边的一个端口接到那边的同一个端口 */
export async function launchRemote({ host = remoteHost(), args = [], defaultViewport } = {}) {
  const port = await freePort();
  const chrome = process.env.SHOT_REMOTE_CHROME || 'google-chrome';
  const flags = [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    '--no-first-run',
    '--password-store=basic', // 不然第一次打开页面要等系统钥匙串，25 秒超时才往下走
    '--disable-background-networking',
    '--proxy-server=http://127.0.0.1:9',
    '--proxy-bypass-list=127.0.0.1',
    '--enable-unsafe-webgpu',
    '--ignore-gpu-blocklist',
    '--enable-features=Vulkan',
    '--use-angle=vulkan',
    '--disable-vulkan-surface',
    ...args,
    ...(process.env.SHOT_REMOTE_FLAGS ?? '').split(' ').filter(Boolean),
  ];
  // 标准输入一断（这边关了、掉线了），后面的 kill 就会跑到
  // 主进程退了，子进程可能还在往目录里写：删到真的没了为止
  const script = `d=$(mktemp -d); trap 'kill $p 2>/dev/null; wait $p 2>/dev/null; for i in 1 2 3 4 5 6; do rm -rf "$d" 2>/dev/null; sleep 0.3; [ -e "$d" ] || break; done' EXIT; ${chrome} ${flags.join(' ')} --user-data-dir="$d/profile" about:blank >"$d/log" 2>&1 & p=$!; (while kill -0 $p 2>/dev/null; do sleep 1; done; tail -n 5 "$d/log" >&2) & cat >/dev/null`;
  const opts = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=15', '-o', 'LogLevel=ERROR'];
  const tunnels = [];
  const ssh = spawn('ssh', [...opts, '-L', `${port}:127.0.0.1:${port}`, host, script], { stdio: ['pipe', 'ignore', 'pipe'] });
  let said = '', gone = false;
  ssh.stderr.on('data', (d) => (said += d));
  ssh.on('close', () => (gone = true));
  const stop = () => {
    ssh.stdin.end();
    for (const t of tunnels) t.kill();
  };
  process.once('exit', stop);
  let browser = null;
  for (let i = 0; i < 80 && !browser && !gone; i++) {
    await sleep(250);
    browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${port}`, defaultViewport }).catch(() => null);
  }
  if (!browser) {
    stop();
    throw new Error(`远程浏览器没起来（${host}）：${said.replace(/^channel.*$/gm, '').trim() || '没有输出'}`);
  }
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (...a) => {
    const page = await newPage(...a);
    const shot = page.screenshot.bind(page);
    page.screenshot = async (o) => {
      await page.evaluate(coverCanvases);
      try {
        return await shot(o);
      } finally {
        await page.evaluate(() => document.querySelectorAll('[data-shot-cover]').forEach((e) => e.remove())).catch(() => {});
      }
    };
    return page;
  };
  const open = new Set();
  return {
    browser,
    async reverse(p) {
      if (open.has(p)) return;
      open.add(p);
      const t = spawn('ssh', [...opts, '-o', 'ExitOnForwardFailure=yes', '-R', `127.0.0.1:${p}:127.0.0.1:${p}`, host, 'echo up; cat >/dev/null'], { stdio: ['pipe', 'pipe', 'pipe'] });
      tunnels.push(t);
      let err = '';
      t.stderr.on('data', (d) => (err += d));
      await new Promise((ok, no) => {
        t.stdout.once('data', ok);
        t.once('close', () => no(new Error(`端口 ${p} 接不到远程（${host}）：${err.trim()}`)));
      });
    },
    async close() {
      await browser.close().catch(() => {});
      stop();
      if (!gone) await Promise.race([new Promise((r) => ssh.once('close', r)), sleep(4000)]);
      process.removeListener('exit', stop);
    },
  };
}
