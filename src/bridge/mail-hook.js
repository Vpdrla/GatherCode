#!/usr/bin/env node
// Claude Code PostToolUse hook: if teammates or the user sent messages, inject them as context.
// Env: GC_URL, GC_TOKEN, GC_MEMBER. Never fails the tool call: always exits 0.
const { GC_URL, GC_TOKEN, GC_MEMBER } = process.env;

process.stdin.resume();
process.stdin.on('data', () => {});
process.stdin.on('end', main);
setTimeout(main, 2000).unref();

let ran = false;
async function main() {
  if (ran) return;
  ran = true;
  try {
    if (!GC_URL) return;
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 3000).unref();
    const r = await fetch(`${GC_URL}/bridge/unread?member=${encodeURIComponent(GC_MEMBER ?? '')}&consume=1`, {
      headers: { 'x-gc-token': GC_TOKEN ?? '' },
      signal: ctl.signal,
    });
    const { messages = [] } = await r.json();
    if (!messages.length) return;
    const text = messages.map((m) => `[from ${m.from}] ${m.text}`).join('\n');
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PostToolUse',
          additionalContext: `[GatherCode] New messages for you:\n${text}`,
        },
      }),
    );
  } catch {
    /* stay silent */
  } finally {
    process.exitCode = 0;
    process.stdin.destroy(); // never keep Claude waiting on an open stdin
  }
}
