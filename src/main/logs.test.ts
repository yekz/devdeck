import { describe, expect, it } from 'vitest';
import { LogBuffer, stripAnsi } from './logs';

describe('stripAnsi', () => {
  it('去掉颜色与光标控制序列', () => {
    expect(stripAnsi('\u001b[32mvite\u001b[39m ready')).toBe('vite ready');
    expect(stripAnsi('\u001b[2K\u001b[1Grebuild')).toBe('rebuild');
  });

  it('普通文本不动', () => {
    expect(stripAnsi('server listening on 3340')).toBe('server listening on 3340');
  });
});

describe('LogBuffer', () => {
  it('按行追加，保留最后 n 行', () => {
    const buffer = new LogBuffer(3);
    buffer.write('a\nb\nc\nd\n');
    expect(buffer.snapshot(2)).toEqual(['c', 'd']);
  });

  it('不足一行时先缓存，换行后才输出', () => {
    const buffer = new LogBuffer(10);
    buffer.write('half');
    expect(buffer.snapshot(10)).toEqual(['half']);
    expect(buffer.length).toBe(0);
    buffer.write('-line\n');
    expect(buffer.snapshot(10)).toEqual(['half-line']);
    expect(buffer.length).toBe(1);
  });

  it('超过容量时丢最旧的', () => {
    const buffer = new LogBuffer(3);
    for (const line of ['1', '2', '3', '4', '5']) buffer.write(`${line}\n`);
    expect(buffer.snapshot(10)).toEqual(['3', '4', '5']);
    expect(buffer.length).toBe(3);
  });

  it('超长单行被截断，避免撑爆内存', () => {
    const buffer = new LogBuffer(5, 20);
    buffer.write(`${'x'.repeat(100)}\n`);
    const [line] = buffer.snapshot(1);
    expect(line.length).toBeLessThanOrEqual(21);
  });

  it('CRLF 不会留下 \\r', () => {
    const buffer = new LogBuffer(5);
    buffer.write('one\r\ntwo\r\n');
    expect(buffer.snapshot(5)).toEqual(['one', 'two']);
  });
});
