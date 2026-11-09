/** 每服务一个环形日志缓冲：剥 ANSI、按行切、超长行截断。 */

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

export function stripAnsi(input: string): string {
  return input.replace(ANSI, '').replace(/\r/g, '');
}

export class LogBuffer {
  private lines: string[] = [];
  private partial = '';

  constructor(private readonly cap: number = 500, private readonly maxLine = 2000) {}

  /** 写入一块输出，返回这次完整成型的新行（用于推给界面）。 */
  write(chunk: string): string[] {
    this.partial += chunk;
    const parts = this.partial.split('\n');
    this.partial = parts.pop() ?? '';
    // 防止脚本输出没有换行的超长内容把内存撑大
    if (this.partial.length > this.maxLine) this.partial = this.partial.slice(-this.maxLine);

    const fresh: string[] = [];
    for (const raw of parts) {
      const line = stripAnsi(raw).slice(0, this.maxLine);
      this.lines.push(line);
      fresh.push(line);
    }
    if (this.lines.length > this.cap) {
      this.lines.splice(0, this.lines.length - this.cap);
    }
    return fresh;
  }

  snapshot(n: number = 200): string[] {
    const tail = this.partial ? [...this.lines, stripAnsi(this.partial)] : this.lines;
    return tail.slice(-Math.max(1, n));
  }

  get length(): number {
    return this.lines.length;
  }

  clear(): void {
    this.lines = [];
    this.partial = '';
  }
}
