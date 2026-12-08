// 陈列页用的相机操作：拖拽转视角、滚轮缩放、Shift/中键拖拽平移。游戏本体不用它。
import type { TopDownCamera } from './camera';

export interface CameraControlOptions {
  minDistance?: number;
  maxDistance?: number;
  minPitch?: number;
  maxPitch?: number;
  /** 参数变了之后回调（比如把当前参数显示出来） */
  onChange?: () => void;
}

/** 给画布挂上鼠标操作，返回卸载函数 */
export function attachCameraControls(
  canvas: HTMLCanvasElement,
  camera: TopDownCamera,
  options: CameraControlOptions = {},
): () => void {
  const minD = options.minDistance ?? 2;
  const maxD = options.maxDistance ?? 200;
  const minP = options.minPitch ?? 0.1;
  const maxP = options.maxPitch ?? Math.PI / 2;
  let dragging = false;
  let pan = false;
  let lastX = 0;
  let lastY = 0;

  const down = (e: PointerEvent): void => {
    dragging = true;
    pan = e.button === 1 || e.shiftKey;
    lastX = e.clientX;
    lastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent): void => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    if (pan) {
      // 沿地面平移：一个像素对应的米数按注视点处的深度估
      const k = camera.metersPerPixel(camera.distance, canvas.clientHeight || 1);
      const cy = Math.cos(camera.yaw);
      const sy = Math.sin(camera.yaw);
      const fwd = dy / Math.max(Math.sin(camera.pitch), 0.2);
      camera.target = [
        camera.target[0] - (dx * cy + fwd * sy) * k,
        camera.target[1],
        camera.target[2] - (-dx * sy + fwd * cy) * k,
      ];
    } else {
      camera.yaw -= dx * 0.006;
      camera.pitch = Math.min(maxP, Math.max(minP, camera.pitch + dy * 0.005));
    }
    options.onChange?.();
  };
  const up = (e: PointerEvent): void => {
    dragging = false;
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
  };
  const wheel = (e: WheelEvent): void => {
    e.preventDefault();
    camera.distance = Math.min(maxD, Math.max(minD, camera.distance * Math.exp(e.deltaY * 0.001)));
    options.onChange?.();
  };
  const menu = (e: Event): void => e.preventDefault();

  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('wheel', wheel, { passive: false });
  canvas.addEventListener('contextmenu', menu);
  return () => {
    canvas.removeEventListener('pointerdown', down);
    canvas.removeEventListener('pointermove', move);
    canvas.removeEventListener('pointerup', up);
    canvas.removeEventListener('pointercancel', up);
    canvas.removeEventListener('wheel', wheel);
    canvas.removeEventListener('contextmenu', menu);
  };
}
