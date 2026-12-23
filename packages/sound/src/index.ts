// 声音：现场合成，没有音频文件。环境声和脚步在 ambience.ts，背景音乐在 music.ts，单个的声音在 sfx.ts，要自己拼用 synth.ts。
export { LISTEN_LABEL, createAmbience, footstep, loopBuffer, mixOf } from './ambience';
export type { Ambience, AmbienceOptions, Call, Env, Ground, Listen, Mix } from './ambience';
export { SCALE, compose, createMusic, degree, hall, pluck, sound } from './music';
export type { Mood, Music, Note } from './music';
export { sfx } from './sfx';
export { noise, open, prepare, tone } from './synth';
