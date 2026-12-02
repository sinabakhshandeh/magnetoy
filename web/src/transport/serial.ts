import type { Source } from './source';

/** Web Serial transport (Chrome / Edge). Talks to the 2GO kit's virtual COM port. */
export class SerialSource implements Source {
  readonly name = 'USB serial';
  private port?: SerialPort;
  private reader?: ReadableStreamDefaultReader<Uint8Array>;
  private closing = false;
  private done?: Promise<void>;

  constructor(private readonly baudRate = 115200) {}

  static supported(): boolean {
    return 'serial' in navigator;
  }

  async open(onLine: (line: string) => void, onClose: (err?: unknown) => void): Promise<void> {
    this.port = await navigator.serial.requestPort();
    await this.port.open({ baudRate: this.baudRate });
    // The kit's J-Link CDC bridge drops bytes written right after the port opens: let it settle first.
    await new Promise((r) => setTimeout(r, 400));
    this.closing = false;
    this.done = this.readLoop(onLine).then(
      () => onClose(),
      (e) => onClose(e),
    );
  }

  private async readLoop(onLine: (line: string) => void): Promise<void> {
    const port = this.port!;
    const decoder = new TextDecoder();
    let buf = '';
    while (port.readable && !this.closing) {
      const reader = port.readable.getReader();
      this.reader = reader;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let i: number;
          while ((i = buf.indexOf('\n')) >= 0) {
            onLine(buf.slice(0, i));
            buf = buf.slice(i + 1);
          }
          if (buf.length > 4096) buf = ''; // garbage without newlines: drop it
        }
      } catch (e) {
        // Non-fatal errors (framing/parity/overrun) leave port.readable set: loop and keep reading.
        if (this.closing || !port.readable) throw e;
      } finally {
        reader.releaseLock();
      }
    }
  }

  async close(): Promise<void> {
    this.closing = true;
    await this.reader?.cancel().catch(() => {});
    await this.done?.catch(() => {});
    await this.port?.close().catch(() => {});
    this.port = undefined;
  }

  async send(cmd: string): Promise<void> {
    const w = this.port?.writable?.getWriter();
    if (!w) return;
    try {
      await w.write(new TextEncoder().encode(cmd + '\n'));
    } finally {
      w.releaseLock();
    }
  }
}
