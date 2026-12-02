/** A line-oriented data source: real USB serial, or the built-in simulator. */
export interface Source {
  readonly name: string;
  /** Start delivering lines. `onClose` fires once when the source stops (err set if it failed). */
  open(onLine: (line: string) => void, onClose: (err?: unknown) => void): Promise<void>;
  close(): Promise<void>;
  /** Send one command line (newline is appended). */
  send(cmd: string): Promise<void>;
}
