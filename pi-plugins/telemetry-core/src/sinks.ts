import { closeSync, constants, fsyncSync, mkdirSync, openSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import type { CanonicalEvent } from "./protocol.ts";

/** A sink consumes only validated, redacted, canonical events. */
export interface TelemetrySink {
  write(event: CanonicalEvent): void;
  flush(): void;
}
export class MemorySink implements TelemetrySink {
  readonly events: CanonicalEvent[] = [];
  write(event: CanonicalEvent) { this.events.push(structuredClone(event)); }
  flush() {}
}

/** Synchronous append gives the bus listener a definite write outcome, with no unbounded queue. */
export class JsonlSink implements TelemetrySink {
  private initialized = false;
  constructor(readonly path: string, private readonly syncEachEvent = false) {}
  write(event: CanonicalEvent): void {
    if (!this.initialized) mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const flags = constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW
      | (this.initialized ? 0 : constants.O_CREAT | constants.O_EXCL);
    const fd = openSync(this.path, flags, 0o600);
    this.initialized = true;
    try {
      const bytes = Buffer.from(JSON.stringify(event) + "\n");
      let offset = 0;
      while (offset < bytes.length) {
        const written = writeSync(fd, bytes, offset, bytes.length - offset);
        if (written === 0) throw new Error("zero_byte_write");
        offset += written;
      }
      if (this.syncEachEvent) fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
  flush(): void {
    if (!this.initialized) return;
    const fd = openSync(this.path, constants.O_WRONLY | constants.O_NOFOLLOW);
    try { fsyncSync(fd); } finally { closeSync(fd); }
  }
}
