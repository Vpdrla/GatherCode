// Run one headless CLI turn: spawn, feed the prompt on stdin, parse the JSON stream, collect a TurnResult.
import { spawnCli, killTree } from './util/proc.js';
import { createLineSplitter } from './util/ndjson.js';
import { clip } from './tools/common.js';

export function startTurn({ command, args, stdin = '', cwd, env, parser, onEvent = () => {}, timeoutMs = 0 }) {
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
    let timer = null;

    const finish = (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (result?.sessionId) sessionId = result.sessionId;
      const usage = result?.usage && (result.usage.input || result.usage.output || result.usage.costUsd) ? result.usage : stepUsage;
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
      resolve({ ok, text: result?.text || collected, sessionId, usage, exitCode, ...(error ? { error } : {}), errors, stderr });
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
        else if (e.type === 'result') result = e;
        else if (e.type === 'usage') {
          stepUsage.input += e.usage.input;
          stepUsage.output += e.usage.output;
          stepUsage.costUsd += e.usage.costUsd;
        }
        onEvent(e);
      }
    });
    const err = createLineSplitter((line) => {
      stderr = (stderr + line + '\n').slice(-6000);
      onEvent({ type: 'stderr', text: clip(line, 1000) });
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
