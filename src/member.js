// One team member: a tool + an ordered list of accounts. A turn runs the real CLI in the current
// account's isolated home; when that account runs out of usage it is benched until its reset time
// and the turn is retried on the next account, carrying the conversation over when possible.
import { startTurn } from './runner.js';
import { detectTurnLimit } from './limits.js';
import { clip } from './tools/common.js';
import { envFor } from './tools/index.js';

export class Member {
  // sandbox({ command, args, cwd, env, acct, interactive }) → { command, args, env, cleanup }: run in a container
  constructor({ spec, tool, toolCfg = {}, flags = null, accounts, hub, cooldownMin = 60, timeoutMin = 0, handoff = () => '', prepareTurn, cwd, sandbox = null, untrusted = false }) {
    this.spec = spec;
    this.name = spec.name;
    this.tool = tool;
    this.toolCfg = { command: toolCfg.command ?? tool.defaultCommand, prefixArgs: toolCfg.prefixArgs ?? [], extraArgs: toolCfg.extraArgs ?? [] };
    this.flags = flags;
    this.accounts = accounts;
    this.hub = hub;
    this.cooldownMin = cooldownMin;
    this.timeoutMin = timeoutMin;
    this.handoff = handoff;
    this.prepareTurn = prepareTurn ?? (async () => ({ argOpts: {}, rulesPrefix: '' }));
    this.cwd = cwd;
    this.sandbox = sandbox;
    this.untrusted = untrusted; // the project's own servers, hooks and plugins for this tool are not trusted
    this.noAutoMode = new Set(); // accounts that refused the tool's own auto mode (they get acceptEdits)
    this.autoModeOk = new Set(); // accounts on which a turn in auto mode has worked
    this.status = 'idle';
    this.account = null;
    this.sessionId = null;
    this.usage = { input: 0, output: 0, costUsd: 0 };
    this.byAccount = {}; // the same, per account name
    this.history = [];
    this.turns = 0;
    this.current = null;
    this.stopReason = null;
    this.pendingCarry = null; // handoff text for the next turn after a manual switch
  }

  #emit(e) {
    this.hub?.emit({ member: this.name, ...e });
  }

  candidates() {
    return (this.spec.accounts ?? []).map((n) => this.accounts.get(this.tool.id, n)).filter(Boolean);
  }

  exhaustedUntil() {
    return this.accounts.earliestReset(this.candidates());
  }

  #pickAccount() {
    const now = Date.now();
    const usable = (a) => this.accounts.isAvailable(a, now) && this.accounts.canUse(a, this.name);
    const list = this.candidates();
    const cur = this.account && list.find((a) => a.id === this.account.id);
    const next = cur && usable(cur) ? cur : list.find(usable);
    if (!next) return null;
    if (this.account && this.account.id !== next.id) this.accounts.release(this.account, this.name);
    this.accounts.claim(next, this.name);
    this.account = next;
    return next;
  }

  release() {
    if (this.account) this.accounts.release(this.account, this.name);
  }

  async turn(prompt, { label = '', ephemeral = false, cwd = this.cwd, timeoutMs = this.timeoutMin * 60_000, env = {}, reported = undefined } = {}) {
    if (this.current || this.status === 'running') return { ok: false, error: `${this.name} is busy`, text: '' };
    // usable accounts exist but other members hold them: wait, this is not exhaustion
    const now = Date.now();
    const free = this.candidates().filter((a) => this.accounts.isAvailable(a, now));
    if (free.length && !free.some((a) => this.accounts.canUse(a, this.name))) {
      const holders = [...new Set(free.flatMap((a) => this.accounts.holders(a)))];
      return { ok: false, waiting: true, text: '', error: `${this.name}: the usable accounts are in use by other members (${holders.join(', ')}).` };
    }
    const turn = ++this.turns;
    this.status = 'running';
    this.stopReason = null;
    this.#emit({ type: 'turn_start', turn, label });
    let carry = this.pendingCarry ? `${this.pendingCarry}\n\n` : '';
    this.pendingCarry = null;
    let last = null;

    const end = (r, status = 'idle') => {
      this.status = status;
      this.#emit({ type: 'turn_end', turn, label, ok: r.ok, text: clip(r.text ?? '', 3000), error: r.error, usage: r.usage, total: { ...this.usage }, turns: this.turns, accounts: structuredClone(this.byAccount), sessionId: this.sessionId, account: this.account?.name ?? null });
      return r;
    };

    for (;;) {
      const acct = this.#pickAccount();
      if (!acct) {
        if (!this.candidates().length) {
          return end({ ok: false, text: '', error: `${this.name}: no usable account (add a registered ${this.tool.id} account to the team config).` });
        }
        const resetAt = this.exhaustedUntil();
        this.#emit({ type: 'member_exhausted', resetAt });
        return end({ ok: false, limited: true, resetAt, text: last?.text ?? '', error: `${this.name}: every account is out of usage.` }, 'exhausted');
      }
      const { argOpts = {}, rulesPrefix = '' } = (await this.prepareTurn(this, acct)) ?? {};
      const sessionId = ephemeral ? null : this.sessionId;
      const prefix = !sessionId && this.tool.rulesVia === 'prompt' && rulesPrefix ? `${rulesPrefix}\n\n` : '';
      const args = [
        ...this.toolCfg.prefixArgs,
        ...this.tool.buildArgs({ sessionId, model: this.spec.model, effort: this.spec.effort, permission: this.spec.permission, argOpts, extraArgs: this.toolCfg.extraArgs, timeoutMin: this.timeoutMin, untrusted: this.untrusted, autoMode: !this.noAutoMode.has(acct.id) }, this.flags),
      ];
      // the tool's own auto mode, on this account (permission "auto" where the CLI has it)
      const autoUsed = !!this.tool.autoMode && !['yolo', 'ask'].includes(this.spec.permission) && !!this.flags?.has('--permission-mode=auto') && !this.noAutoMode.has(acct.id);
      const boxed = this.sandbox ? this.sandbox({ command: this.toolCfg.command, args, cwd, env: { ...env, ...(argOpts.env ?? {}), GC_MEMBER: this.name }, acct, turn }) : null;
      this.current = startTurn({
        command: boxed ? boxed.command : this.toolCfg.command,
        args: boxed ? boxed.args : args,
        stdin: this.tool.stdin(prefix + carry + prompt),
        cwd,
        env: boxed ? boxed.env : { ...process.env, ...env, ...envFor(this.tool, acct), ...(argOpts.env ?? {}), GC_MEMBER: this.name }, // argOpts.env: what prepare set for this turn
        parser: this.tool.createParser(),
        onEvent: (e) => this.#emit({ ...e, account: acct.name }),
        timeoutMs,
        reported, // has the member handed in what this turn was for? (see startTurn)
      });
      let r;
      try {
        r = await this.current.promise;
      } finally {
        boxed?.cleanup?.(); // the container outlives a killed docker client
      }
      this.current = null;
      if (r.leftRunning) this.#emit({ type: 'background_stopped', tasks: r.leftRunning });
      last = r;
      const mine = (this.byAccount[acct.name] ??= { input: 0, output: 0, costUsd: 0 });
      for (const k of ['input', 'output', 'costUsd']) {
        this.usage[k] += r.usage?.[k] ?? 0;
        mine[k] += r.usage?.[k] ?? 0;
      }

      if (r.ok) {
        if (autoUsed) this.autoModeOk.add(acct.id);
        if (this.autoTrial === acct.id) {
          // auto mode failed and acceptEdits worked: keep acceptEdits on this account
          this.autoTrial = null;
          this.#emit({ type: 'warning', text: `${this.name}: ${this.tool.label}'s auto mode did not work on account ${acct.name}, so this member uses acceptEdits there (edits allowed, an allow list for the rest).` });
        }
        this.accounts.markOk(acct);
        if (!ephemeral && r.sessionId) this.sessionId = r.sessionId;
        this.history = [...this.history, clip(r.text, 1500)].slice(-5);
        return end(r);
      }
      if (this.stopReason) return end(r, 'idle');

      const lim = detectTurnLimit(r);
      // the first failure in auto mode on an account: the same turn once more with acceptEdits; if that works,
      // the account stays on acceptEdits (whatever words the CLI used to refuse auto mode)
      if (!lim.limited && autoUsed && !this.autoModeOk.has(acct.id)) {
        this.noAutoMode.add(acct.id);
        this.autoTrial = acct.id;
        continue;
      }
      if (this.autoTrial === acct.id) {
        // acceptEdits failed too: auto mode was not the problem
        this.autoTrial = null;
        this.noAutoMode.delete(acct.id);
      }
      if (!lim.limited) return end(r);

      const resetAt = lim.resetAt ?? Date.now() + this.cooldownMin * 60_000;
      this.accounts.markLimited(acct, resetAt);
      this.accounts.release(acct, this.name);
      this.#emit({ type: 'account_limited', account: acct.name, resetAt, reason: lim.reason });
      const prevDir = acct.dir;
      const next = this.#pickAccount();
      if (!next) continue; // loop top reports exhaustion
      let carried = 'none';
      if (!ephemeral && this.sessionId) {
        if (this.tool.transcript?.copy(prevDir, next.dir, this.sessionId)) carried = 'transcript';
        else {
          this.sessionId = null;
          carry = `${this.handoff()}\n\n`;
          carried = 'summary';
        }
      }
      this.#emit({ type: 'account_switched', from: acct.name, to: next.name, carried });
    }
  }

  // Manual account change (/switch). Carries the conversation like an automatic failover.
  switchTo(acct) {
    if (this.current || this.status === 'running') return { ok: false, error: `${this.name} is busy and can't switch now. Run /stop ${this.name} and try again.` };
    if (acct.tool !== this.tool.id) return { ok: false, error: `${acct.name} is a ${acct.tool} account.` };
    if (!this.accounts.canUse(acct, this.name)) return { ok: false, error: `Account ${acct.name} is in use by ${this.accounts.holders(acct).join(', ')}.` };
    const prev = this.account;
    if (prev?.id === acct.id) return { ok: true, carried: 'none' };
    let carried = 'none';
    if (prev && this.sessionId) {
      if (this.tool.transcript?.copy(prev.dir, acct.dir, this.sessionId)) carried = 'transcript';
      else {
        this.sessionId = null;
        this.pendingCarry = this.handoff();
        carried = 'summary';
      }
    }
    if (prev) this.accounts.release(prev, this.name);
    this.accounts.claim(acct, this.name);
    this.account = acct;
    if (this.status === 'exhausted' && this.accounts.isAvailable(acct)) this.status = 'idle';
    this.#emit({ type: 'account_switched', from: prev?.name ?? null, to: acct.name, carried, manual: true });
    return { ok: true, carried };
  }

  stop(reason = 'user') {
    if (!this.current) return false;
    this.stopReason = reason;
    return this.current.kill(reason);
  }

  // Open the real interactive CLI on this member's account and conversation.
  // /attach in two steps, so the CLI can run in whichever terminal the user is at (also an attached UI):
  // attachStart → { command, args, cwd, env (only what to add to the environment) }; then attachEnd.
  async attachStart() {
    if (this.status === 'attached') throw new Error(`${this.name} is already attached in another window.`);
    const acct = this.#pickAccount();
    if (!acct) throw new Error(`${this.name}: no usable account.`);
    const { argOpts = {} } = (await this.prepareTurn(this, acct)) ?? {};
    this.attachPrev = this.status;
    this.status = 'attached';
    this.#emit({ type: 'attached', account: acct.name });
    const args = [...this.toolCfg.prefixArgs, ...this.tool.attach({ sessionId: this.sessionId, argOpts }).args];
    if (this.sandbox) {
      const boxed = this.sandbox({ command: this.toolCfg.command, args, cwd: this.cwd, env: { GC_MEMBER: this.name }, acct, interactive: true, turn: 'attach' });
      this.attachBox = boxed;
      return { command: boxed.command, args: boxed.args, cwd: this.cwd, env: boxed.env, account: acct };
    }
    return { command: this.toolCfg.command, args, cwd: this.cwd, env: { ...envFor(this.tool, acct), GC_MEMBER: this.name }, account: acct };
  }

  attachEnd() {
    this.attachBox?.cleanup?.();
    this.attachBox = null;
    if (this.status !== 'attached') return;
    this.status = this.attachPrev === 'running' ? 'idle' : this.attachPrev ?? 'idle';
    this.#emit({ type: 'detached' });
  }

  async attach(run) {
    const { account, ...spec } = await this.attachStart();
    try {
      await run({ ...spec, env: { ...process.env, ...spec.env } });
    } finally {
      this.attachEnd();
    }
  }
}
