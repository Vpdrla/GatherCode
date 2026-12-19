import fs from 'node:fs';
import path from 'node:path';

// In-memory event log with subscribers; optionally mirrored to a JSONL file.
export class EventHub {
  constructor({ logFile } = {}) {
    this.history = [];
    this.subscribers = new Set();
    this.seq = 0;
    this.stream = null;
    if (logFile) {
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      this.stream = fs.createWriteStream(logFile, { flags: 'a' });
      this.stream.on('error', () => {
        this.stream = null;
      });
    }
  }

  emit(evt) {
    const e = { seq: ++this.seq, ts: Date.now(), ...evt };
    this.history.push(e);
    this.stream?.write(JSON.stringify(e) + '\n');
    for (const fn of this.subscribers) {
      try {
        fn(e);
      } catch {
        /* a broken subscriber must not break the session */
      }
    }
    return e;
  }

  subscribe(fn) {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }

  close() {
    this.stream?.end();
    this.stream = null;
  }
}
