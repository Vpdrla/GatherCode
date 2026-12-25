// Run one headless CLI turn: spawn, feed the prompt on stdin, parse the JSON stream, collect a TurnResult.
import { spawnCli, killTree, killLeftovers } from './util/proc.js';
import { createLineSplitter } from './util/ndjson.js';
import { clip } from './tools/common.js';

// A turn ends when the CLI's output closes. A CLI that is done can leave it open, so the member would
// look busy forever; then the turn ends with what the CLI said, and what it left running is stopped:
// - a process it started holds the pipe after the CLI exited: exitGraceMs after the exit;
// - it gave its result and went quiet without exiting: resultGraceMs of silence after a result.
// Claude Code also stays after a result while something runs in the background, and answers again when
// that ends (tests, a build), so the turn then waits up to backgroundGraceMs. A dev server never ends:
// reported(text) says the member has already handed in its work, and then resultGraceMs is enough.
const EXIT_GRACE_MS = 2000;
const RESULT_GRACE_MS = 20_000;
const BACKGROUND_GRACE_MS = 10 * 60_000;
const WORKING = new Set(['text', 'thinking', 'tool', 'tool_result', 'subagent']);

export function startTurn({ command, args, stdin = '', cwd, env, parser, onEvent = () => {}, timeoutMs = 0, reported = () => false, exitGraceMs = EXIT_GRACE_MS, resultGraceMs = RESULT_GRACE_MS, backgroundGraceMs = BACKGROUND_GRACE_MS }) {
  let child = null;
  let stopReason = null;
  const promise = new Promise((resolve) => {
    let result = null;
    let collected = '';
    let stderr = '';
    let sessionId = null;
    let spawnError = null;
    let timedOut = false;
    let settled = false;
    const errors = [];
    const stepUsage = { input: 0, output: 0, costUsd: 0 };
    const resultUsage = { input: 0, output: 0, costUsd: 0 };
    let timer = null;
    let exitTimer = null;
    let quietTimer = null;
    let background = []; // what the CLI says still runs in the background
    let again = false; // after a result the CLI went on (a background command ended, it works or thinks): another result is due
    let leftRunning = null; // of that, what was stopped to end the turn

    const finish = (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(exitTimer);
      clearTimeout(quietTimer);
      if (result?.sessionId) sessionId = result.sessionId;
      const usage = resultUsage.input || resultUsage.output || resultUsage.costUsd ? resultUsage : stepUsage;
      let ok;
      let error;
      if (spawnError) error = spawnError;
      else if (timedOut) error = 'timeout';
      else if (stopReason) error = `stopped (${stopReason})`;
      if (error) ok = false;
      else if (result) {
        ok = !!result.ok;
        if (!ok) error = clip(result.text || errors.at(-1) || `exit code ${exitCode}`, 600);
      } else {
        ok = exitCode === 0 && errors.length === 0;
        if (!ok) error = clip(errors.at(-1) || stderr.trim() || `exited with code ${exitCode}`, 600);
      }
      resolve({ ok, text: result?.text || collected, sessionId, usage, exitCode, ...(error ? { error } : {}), ...(leftRunning?.length ? { leftRunning } : {}), errors, stderr });
    };

    try {
      child = spawnCli(command, args, { cwd, env });
    } catch (e) {
      spawnError = `failed to start ${command}: ${e.message}`;
      return finish(-1);
    }
    if (timeoutMs) {
      timer = setTimeout(() => {
        timedOut = true;
        killTree(child);
      }, timeoutMs);
    }

    const out = createLineSplitter((line) => {
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        onEvent({ type: 'stderr', text: clip(line, 1000) });
        return;
      }
      for (const e of parser(obj)) {
        if (e.type === 'init' && e.sessionId) sessionId = e.sessionId;
        else if (e.type === 'text' && !e.sub) collected += e.delta ? e.text : (collected && !collected.endsWith('\n') ? '\n' : '') + e.text; // delta: a piece of the same message
        else if (e.type === 'error') errors.push(e.text);
        else if (e.type === 'background') {
          if (result && background.length && !e.tasks?.length) again = true;
          background = e.tasks ?? [];
        }
        else if (e.type === 'result') {
          result = e;
          again = false;
          // a CLI that answers more than once reports each answer's tokens, and the cost of all so far
          resultUsage.input += e.usage?.input ?? 0;
          resultUsage.output += e.usage?.output ?? 0;
          resultUsage.costUsd = Math.max(resultUsage.costUsd, e.usage?.costUsd ?? 0);
        }
        else if (e.type === 'usage') {
          stepUsage.input += e.usage.input;
          stepUsage.output += e.usage.output;
          stepUsage.costUsd += e.usage.costUsd;
        }
        if (result && WORKING.has(e.type)) again = true;
        onEvent(e);
      }
      if (result && !settled) armQuiet();
    });
    const err = createLineSplitter((line) => {
      stderr = (stderr + line + '\n').slice(-6000);
      onEvent({ type: 'stderr', text: clip(line, 1000) });
    });
    // the turn is over though the output is still open: end it with what was said, stop what is left
    const endOpen = (code) => {
      if (settled) return;
      leftRunning = background;
      out.end();
      err.end();
      finish(code);
      killLeftovers(child);
    };
    function armQuiet() {
      clearTimeout(quietTimer);
      const waits = again || (background.length > 0 && !reported(result?.text ?? ''));
      quietTimer = setTimeout(() => endOpen(child.exitCode ?? 0), waits ? Math.max(backgroundGraceMs, resultGraceMs) : resultGraceMs);
    }
    child.on('exit', (code) => {
      exitTimer = setTimeout(() => endOpen(code ?? -1), exitGraceMs);
    });
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (e) => {
      spawnError = e.code === 'ENOENT' ? `command not found: ${command} (ENOENT)` : `failed to start ${command}: ${e.message}`;
      finish(-1);
    });
    child.on('close', (code) => {
      out.end();
      err.end();
      finish(code);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(stdin);
  });

  return {
    promise,
    kill(reason = 'user') {
      if (!child) return false;
      stopReason = reason;
      killTree(child);
      return true;
    },
  };
}

export function runTurn(opts) {
  return startTurn(opts).promise;
}
