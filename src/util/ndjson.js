import { StringDecoder } from 'node:string_decoder';

// Split a byte/string stream into lines. Handles CRLF, chunk boundaries in the
// middle of a line or a multibyte character, and skips blank lines.
export function createLineSplitter(onLine) {
  const decoder = new StringDecoder('utf8');
  let buf = '';
  const flush = (final) => {
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).replace(/\r$/, '');
      buf = buf.slice(idx + 1);
      if (line.trim()) onLine(line);
    }
    if (final) {
      const rest = buf.replace(/\r$/, '');
      buf = '';
      if (rest.trim()) onLine(rest);
    }
  };
  return {
    push(chunk) {
      buf += typeof chunk === 'string' ? chunk : decoder.write(chunk);
      flush(false);
    },
    end() {
      buf += decoder.end();
      flush(true);
    },
  };
}
