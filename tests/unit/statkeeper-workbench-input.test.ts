import {describe, expect, it} from 'vitest';
import {formatWorkbenchTime, parseWorkbenchClock} from '@/courtside/core/statkeeper-workbench-input';
import {videoTimeMilliseconds} from '@/courtside/adapters/youtube/iframe-player';

describe('Statkeeper browser time boundaries', () => {
  it('preserves subsecond evidence and countdown input without confusing video with clock time', () => {
    expect(videoTimeMilliseconds(42.1254)).toBe(42125);
    expect(parseWorkbenchClock('9:18.250')).toBe(558250);
    for (const ms of [0, 1, 42125, 600000, 3661123]) expect(parseWorkbenchClock(formatWorkbenchTime(ms))).toBe(ms);
  });
  it('does not silently turn unavailable video or malformed clock text into zero', () => {
    for (const value of [NaN, Infinity, -1, Number.MAX_SAFE_INTEGER]) expect(() => videoTimeMilliseconds(value)).toThrow();
    for (const value of ['', 'abc', '1:99', '-1:00', '1:2', '1:00.1234', '9007199254740991:00']) expect(() => parseWorkbenchClock(value)).toThrow();
  });
});
