// 苹果触屏设备的识别：iPhone、报真名的 iPad、自称 Mac 的 iPad 算；真 Mac、安卓、Windows 触屏本、读不到的不算。
import { describe, expect, it } from 'vitest';
import { isAppleTouch } from './device';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const IPAD_OLD = 'Mozilla/5.0 (iPad; CPU OS 12_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.1 Mobile/15E148 Safari/604.1';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9a) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Mobile Safari/537.36';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36';

describe('isAppleTouch', () => {
  it('iPhone、iPad（报真名的和自称 Mac 的）算', () => {
    expect(isAppleTouch({ userAgent: IPHONE, maxTouchPoints: 5 })).toBe(true);
    expect(isAppleTouch({ userAgent: IPAD_OLD })).toBe(true);
    expect(isAppleTouch({ userAgent: MAC, maxTouchPoints: 5 })).toBe(true);
  });
  it('真的 Mac、安卓、带触屏的 Windows 不算', () => {
    expect(isAppleTouch({ userAgent: MAC, maxTouchPoints: 0 })).toBe(false);
    expect(isAppleTouch({ userAgent: MAC })).toBe(false);
    expect(isAppleTouch({ userAgent: ANDROID, maxTouchPoints: 5 })).toBe(false);
    expect(isAppleTouch({ userAgent: WINDOWS, maxTouchPoints: 10 })).toBe(false);
  });
  it('读不到 navigator 的当不是', () => {
    expect(isAppleTouch({})).toBe(false);
    expect(isAppleTouch()).toBe(false);
  });
});
