// 엔진이 쓰는 운영체제 구분.
export const isWindows = typeof process !== 'undefined' && process.platform === 'win32';
