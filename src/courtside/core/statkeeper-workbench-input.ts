export function parseWorkbenchClock(text: string): number {
  const match = /^(\d+):([0-5]\d)(?:\.(\d{1,3}))?$/.exec(text.trim());
  if (!match) throw new Error('Use minutes:seconds');
  const ms = (Number(match[1]) * 60 + Number(match[2])) * 1000 + Number((match[3] ?? '').padEnd(3, '0'));
  if (!Number.isSafeInteger(ms)) throw new Error('Clock is outside the supported range');
  return ms;
}
export function formatWorkbenchTime(ms: number): string {
  return `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}${ms % 1000 ? `.${String(ms % 1000).padStart(3, '0')}` : ''}`;
}
