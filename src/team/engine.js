// TeamEngine: runs one request with a team of CLI agents. No fixed pipeline: after a kickoff and an
// agreed plan, members are woken only when they have something to do (ready tasks, mail, lead duties).
import fs from 'node:fs';
import path from 'node:path';
import { Board } from '../board.js';
import { Member } from '../member.js';
import { normalizePlan, planToText, resolveMember } from '../plan.js';
import { allSettled } from '../scheduler.js';
import { getTool } from '../tools/index.js';
import { clip } from '../tools/common.js';
import { extractJson } from '../util/json-extract.js';
import { createBridgeHandlers } from '../bridge/handlers.js';
import { startBridgeServer } from '../bridge/server.js';
import { prepareMemberWorkspaces, createIntegration, startNextRound, intoResult } from '../workspace/setup.js';
import { mergeResult, resultBranch } from '../workspace/result.js';
import { Injector } from '../workspace/inject.js';
import { commitAll, mergeBranch, finishMerge, git, diffAgainst, filesWithMarkers, mergeInProgress } from '../workspace/git.js';
import { validateTeam } from './config.js';
import * as P from './prompts.js';
import { findSkills, snapshotSkills } from '../skills.js';
import { Semaphore, toolConfig, probeTools, isExclusive, makePrepareTurn, writeAgentFile, sessionDirFor } from './setup.js';
import { saveState, loadState } from './state.js';
import { runGate } from '../gate.js';
import { projectRules, recentDecisions, recordDecision } from './memory.js';
import { trustState, formatRunnables } from '../trust.js';
import { normalizePersonal } from '../personal.js';
import { loadRoles } from '../roles.js';
import { SANDBOX_DEFAULTS, sandboxProblem, sandboxReady, sandboxAccount, wrapForSandbox, bridgeUrlInSandbox, sandboxHostName } from '../sandbox.js';
import { killTree, spawnCli } from '../util/proc.js';

const REST = new Set(['awaiting_approval', 'done', 'error', 'stopped']);
const OPEN = new Set(['pending', 'in_progress', 'blocked']);
const MAX_TASK_ATTEMPTS = 3;
const MAX_TURN_FAILURES = 2;
const MAX_REVIEW_ROUNDS = 3; // changes asked this often → the task is blocked for the lead or you to settle
const MAX_NO_VERDICT = 2; // review turns without a verdict before the task counts as done anyway
const hhmm = (t) => (t ? new Date(t).toTimeString().slice(0, 5) : '?');
const hasJson = (text) => !!extractJson(text); // the answer a planning turn is for has been given

export class TeamEngine {
  constructor({ id, task, team, accounts, hub, root, tools = {}, capabilities = null, extraEnv = {}, home = null, language = 'English', timeoutMin = 30, mcpServers = {}, skills = {}, personalSetup = true, userHome = null, gh = null, unattended = false, compare = false, sandbox = null }) {
    Object.assign(this, { id, task, accounts, hub, root, capabilities, extraEnv, home, language, timeoutMin, mcpServers });
    this.skillOpts = skills; // { enabled, home, extraDirs, claudePlugins }
    this.personalSetup = normalizePersonal(personalSetup); // what of your setup isolated accounts get (null: nothing)
    this.userHome = userHome; // where your tools' own config lives (tests point it elsewhere)
    this.gh = gh ?? { command: 'gh', prefixArgs: [] }; // GitHub CLI, for pr
    this.unattended = unattended; // nobody at the terminal: no questions, permissions denied, stop when stuck
    this.compare = compare; // every member solves the whole request alone; the lead keeps the best one
    this.sandboxCfg = { ...SANDBOX_DEFAULTS, ...(sandbox ?? {}) }; // image/runtime for team.sandbox
    this.winner = null; // compare: { member, ranking, why }
    this.openMerges = new Map(); // member -> files of a dependency merge left unresolved in its folder
    this.unmerged = []; // [{ member, branch, files }] left out of the integration branch
    this.skills = [];
    this.rawTeam = team;
    this.team = null;
    this.toolCfgs = tools;
    this.state = { phase: 'idle', lead: null, error: null };
    this.members = new Map();
    this.failed = new Map(); // name -> reason
    this.board = new Board({ members: [] });
    this.kickoffs = {};
    this.userNotes = [];
    this.extraAgents = {}; // member -> [{name, description, prompt}] for tools without subagent files
    this.ws = null;
    this.server = null;
    this.gates = new Map();
    this.permSeq = 0;
    this.pendingPerms = new Map();
    this.stopped = false;
    // run loop
    this.busy = new Map(); // member -> job
    this.jobs = new Set();
    this.msgWakes = new Map();
    this.capNotified = new Set();
    this.presented = new Set();
    this.orphanNotified = new Set();
    this.taskAttempts = new Map();
    this.checks = new Map(); // task id -> { gate: [{ ok, code, ms }], gatePassed, reviews: [{ by, verdict, notes }], noVerdict }
    this.feedback = new Map(); // task id -> why it is back with its owner (gate output, review notes)
    this.gateChildren = new Set();
    this.failCount = new Map();
    this.waitingAccount = new Set();
    this.pausedMembers = new Set();
    this.timers = new Set();
    this.restWaiters = [];
    this.stall = { sig: null, stage: 0, pending: '' };
    this.finishSig = null;
    this.finishRequested = false;
    this.finishing = false;
    this.injectorsDirty = false;
    this.waitWarned = new Set();
    this.pendingMail = []; // @messages sent before the run starts
    // after a result: the user's next requests to the team (a new round) or to one member
    this.round = 1;
    this.earlier = null; // { task, report } of the round before
    this.report = '';
    this.hasResult = false; // the current round's result is there
    this.queue = []; // [{ text, to }] waiting for their turn
    this.directing = null; // the member answering the user directly
    this.prUrl = null;
    this.merged = null; // { into, tip, squash, at }: the last time the result went into your branch
    this.open = true; // this process has the session open (see gathercode clean)
  }

  // ---- events / state -------------------------------------------------------------------------
  #emit(e) {
    return this.hub?.emit(e);
  }

  #phase(phase) {
    this.state.phase = phase;
    this.#emit({ type: 'engine_phase', phase });
    this.#saveSoon();
    if (REST.has(phase)) this.#rest();
  }

  #rest() {
    const w = this.restWaiters;
    this.restWaiters = [];
    for (const r of w) r(this.state);
  }

  // Resolves when the engine needs the user or has ended (awaiting_approval, done, error, stopped).
  settled() {
    if (REST.has(this.state.phase) || (this.state.phase === 'paused' && !this.team?.waitForReset)) return Promise.resolve(this.state);
    return new Promise((r) => this.restWaiters.push(r));
  }

  #warn(text) {
    this.#emit({ type: 'warning', text });
  }

  #fail(e) {
    const text = e?.message ?? String(e);
    this.state.error = text;
    this.#emit({ type: 'error', text });
    this.#phase('error');
  }

  #timer(ms, fn) {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, Math.max(0, ms));
    this.timers.add(t);
  }

  specs() {
    return this.team?.members ?? [];
  }

  // Team changes made in the UI (/team set, /role give…). Before the run starts all of it applies.
  // During a run, roles, model, effort, permission and accounts apply from each member's next turn;
  // added, removed or re-tooled members wait for the next run. → the names that wait
  applyTeam(next) {
    this.accounts.refresh?.();
    const v = validateTeam(next, { accounts: this.accounts });
    if (!v.ok) throw new Error(v.errors.join(' '));
    this.rawTeam = next;
    if (!this.team) return [];
    const live = new Map((next.members ?? []).map((s) => [s.name, s]));
    const later = [...live.values()].filter((s) => this.members.get(s.name)?.spec.tool !== s.tool).map((s) => s.name);
    for (const s of this.team.members) if (!live.has(s.name)) later.push(s.name);
    const keep = ['roles', 'model', 'effort', 'permission', 'accounts'];
    this.team = {
      ...this.team,
      members: this.team.members.map((s) => {
        const n = live.get(s.name);
        return n && n.tool === s.tool ? { ...s, ...Object.fromEntries(keep.filter((k) => k in n).map((k) => [k, n[k]])) } : s;
      }),
    };
    for (const s of this.team.members) {
      const m = this.members.get(s.name);
      if (m) m.spec = s;
    }
    this.#emit({ type: 'team_changed', members: this.team.members.map(({ name, tool, roles, model, accounts }) => ({ name, tool, roles, model, accounts })) }); // every UI on this run
    this.#saveSoon();
    return later;
  }

  memberStatus(name) {
    if (this.failed.has(name)) return 'failed';
    if (this.pausedMembers.has(name)) return 'paused';
    return this.members.get(name)?.status ?? 'unknown';
  }

  #usable(name) {
    const m = this.members.get(name);
    if (!m || this.failed.has(name)) return false;
    return m.status !== 'exhausted' || (m.exhaustedUntil() ?? 0) <= Date.now();
  }

  usableNames() {
    return this.specs().map((s) => s.name).filter((n) => this.#usable(n));
  }

  #markFailed(name, reason) {
    if (this.failed.has(name)) return;
    this.failed.set(name, reason);
    this.board.members = this.board.members.filter((n) => n !== name);
    this.#emit({ type: 'member_failed', member: name, reason });
    this.#warn(`${name} stopped after repeated failures (its tasks go to the others): ${clip(reason, 200)}`);
  }

  #setLead(name, votes = null, reason = '') {
    this.state.lead = name;
    this.board.setLead(name);
    this.#emit({ type: 'lead', member: name, votes, reason });
    this.#saveSoon();
  }

  // ---- setup ------------------------------------------------------------------------------------
  async start() {
    this.#emit({ type: 'task_set', task: this.task });
    try {
      await this.#setup();
      if (this.compare) {
        await this.#chooseLead({ quick: true });
        this.#comparePlan();
      } else {
        await this.#chooseLead();
        await this.#negotiate();
      }
      return await this.#afterPlan();
    } catch (e) {
      if (!this.stopped) this.#fail(e);
    }
    return this.state;
  }

  async #setup(restored = null) {
    this.#phase('setup');
    const v = validateTeam(this.rawTeam, { accounts: this.accounts });
    for (const w of v.warnings) this.#warn(w);
    if (!v.ok) throw new Error(`Invalid team config:\n${v.errors.join('\n')}`);
    this.team = v.team;
    if (this.team.sandbox) {
      const problem = sandboxProblem() ?? sandboxReady(this.sandboxCfg);
      if (problem) throw new Error(problem);
    }

    // what this project's own files would make members' CLIs run, and whether you trusted it
    this.trust = trustState(this.root, { home: this.accounts.home });
    if (!this.trust.trusted) {
      this.#warn(`This project has its own MCP servers, hooks or plugins that you have not trusted, so members run without them:\n${formatRunnables(this.trust.items)}\nTo allow them, look at them and run: gathercode trust`);
    }

    for (const [n, reason] of restored?.failed ?? []) this.failed.set(n, reason);
    // with the sandbox on, the CLIs that run are the image's: ask those which flags they have
    const wrap = this.team.sandbox ? (command, args) => wrapForSandbox({ command, args, cwd: this.root, top: this.root, name: this.#containerName('probe', path.basename(command)), cfg: this.sandboxCfg }) : null;
    const caps = await probeTools(this.specs().map((s) => s.tool), this.toolCfgs, this.capabilities, { wrap });
    for (const s of this.specs()) {
      if (!caps.get(s.tool)?.installed) this.#markFailed(s.name, `${s.tool} CLI not found (${toolConfig(this.toolCfgs, s.tool).command}). Is it installed? Try "gathercode doctor".`);
    }
    const names = this.specs().map((s) => s.name).filter((n) => !this.failed.has(n));
    if (!names.length) throw new Error('No team member can run.');

    if (restored) {
      for (const snap of restored.injectors ?? []) await Injector.revert(snap);
      const byDir = new Map();
      const injectors = {};
      for (const [n, dir] of Object.entries(restored.ws.dirs)) {
        if (!fs.existsSync(dir)) throw new Error(`Working folder for ${n} is missing: ${dir}`);
        if (!byDir.has(dir)) byDir.set(dir, new Injector(dir));
        injectors[n] = byDir.get(dir);
      }
      this.ws = { ...restored.ws, injectors, integration: null, warnings: [] };
      this.board = Board.restore(restored.board);
      this.board.members = this.board.members.filter((n) => names.includes(n));
      for (const t of this.board.tasks) if (t.status === 'in_progress') t.status = 'pending';
    } else {
      this.ws = await prepareMemberWorkspaces({ root: this.root, sessionId: this.id, names });
      for (const w of this.ws.warnings) this.#warn(w);
      this.board = new Board({ members: names });
    }
    this.sessionDir = sessionDirFor(this.root, this.id);
    this.board.on((e) => this.#onBoard(e));

    this.bridgeMembers = new Map(names.map((n) => [n, { dir: this.ws.dirs[n], injector: this.ws.injectors[n], tool: this.specs().find((s) => s.name === n).tool }]));
    const handle = createBridgeHandlers({
      board: this.board,
      hub: this.hub,
      members: this.bridgeMembers,
      workspaces: this.ws,
      defineAgentFile: (target, def) => this.#defineAgent(target, def),
      requestPermission: (member, toolName, input) => this.#requestPermission(member, toolName, input),
      checks: {
        needsCheck: (t) => this.#needsCheck(t),
        verdict: (me, t, verdict, notes) => this.#verdict(me, t, verdict, notes),
        reopened: (t) => {
          const c = this.#check(t.id);
          c.gatePassed = false;
          c.noVerdict = 0;
        },
      },
      unattended: this.unattended,
      recordDecision: (me, text) => {
        const saved = recordDecision(this.root, { by: me, text });
        this.#emit({ type: 'decision', member: me, text: saved });
        return saved;
      },
    });
    const hostName = this.team.sandbox ? sandboxHostName(this.sandboxCfg) : null; // how containers reach the bridge
    this.server = await startBridgeServer({ getContext: () => ({ handle, board: this.board, members: this.bridgeMembers }), extraHosts: hostName ? [hostName] : [] });
    this.skills = this.#gatherSkills();
    this.roles = loadRoles({ root: this.root, home: this.accounts.home }); // what each role means
    this.rules = P.rulesText({ language: this.language, skills: this.skills, projectRules: projectRules(this.root), decisions: recentDecisions(this.root) });
    const warned = new Set();
    const personal = this.personalSetup ? { home: this.userHome ?? undefined, share: this.personalSetup, warn: (w) => warned.has(w) || (warned.add(w), this.#warn(w)) } : null;
    const inside = this.team.sandbox ? { node: 'node', url: bridgeUrlInSandbox(this.server.url, hostName) } : null;
    const prepare = makePrepareTurn({ ws: this.ws, sessionDir: this.sessionDir, server: this.server, rules: this.rules, mcpServers: this.mcpServers, skills: this.skills, personal, inside, userHome: this.userHome ?? undefined });
    const prepareTurn = (m, acct) => ((this.injectorsDirty = true), prepare(m, acct));

    this.gates.set('global', new Semaphore(this.team.maxParallel));
    for (const s of this.specs()) {
      if (this.failed.has(s.name)) continue;
      const tool = getTool(s.tool);
      if (isExclusive(s.tool, this.toolCfgs) && !this.gates.has(`tool:${s.tool}`)) this.gates.set(`tool:${s.tool}`, new Semaphore(1));
      // shared folder + bridge config injected into that folder → one turn of that tool at a time, so
      // every run sees its own GC_MEMBER in the injected config
      if (this.ws.mode === 'shared' && (['agy', 'opencode'].includes(tool.id) || tool.injectsWorkspace) && !this.gates.has(`inject:${s.tool}`)) this.gates.set(`inject:${s.tool}`, new Semaphore(1));
      const m = new Member({
        spec: s,
        tool,
        toolCfg: toolConfig(this.toolCfgs, s.tool),
        flags: caps.get(s.tool)?.flags ?? null,
        accounts: this.accounts,
        hub: this.hub,
        cooldownMin: this.team.cooldownMin,
        timeoutMin: this.timeoutMin,
        handoff: () => this.#handoff(s.name),
        prepareTurn,
        cwd: this.ws.dirs[s.name],
        sandbox: this.team.sandbox ? this.#boxFor(s.name, tool) : null,
        untrusted: this.trust.untrustedTools.includes(s.tool),
      });
      const saved = restored?.members?.[s.name];
      if (saved) {
        m.sessionId = saved.sessionId ?? null;
        m.account = saved.account ? this.accounts.get(s.tool, saved.account) : null;
        if (saved.usage) {
          m.usage = saved.usage;
          m.byAccount = saved.byAccount ?? {};
          m.turns = saved.turns ?? 0;
          this.#emit({ type: 'member_usage', member: s.name, total: { ...m.usage }, turns: m.turns, accounts: structuredClone(m.byAccount) });
        }
      }
      this.members.set(s.name, m);
    }
  }

  // --sandbox: run a member's CLI in a container (see src/sandbox.js).
  #containerName(who, n) {
    const safe = (x) => String(x).replace(/[^\w.-]+/g, '_');
    return `gc-${safe(this.id)}-${safe(who)}-${n}-${Math.random().toString(36).slice(2, 6)}`;
  }

  #boxFor(name, tool) {
    return ({ command, args, cwd, env, acct, interactive = false, turn }) => {
      const a = sandboxAccount(tool, acct, { gcHome: this.accounts.home });
      return wrapForSandbox({ command, args, cwd, env: { ...a.env, ...env }, top: this.ws.top ?? this.root, home: a.home, mounts: a.mounts, name: this.#containerName(name, turn), cfg: this.sandboxCfg, interactive });
    };
  }

  #onBoard(e) {
    if (e.kind === 'message') this.#emit({ type: 'message', from: e.message.from, to: e.message.to, text: e.message.text, id: e.message.id });
    else if (e.kind === 'task') this.#emit({ type: 'task', task: e.task });
    else if (e.kind === 'proposal') this.#emit({ type: 'proposal', proposal: e.proposal });
    else if (e.kind === 'question') this.#emit({ type: e.question.status === 'open' ? 'question' : 'question_answered', id: e.question.id, from: e.question.from, text: e.question.text, answer: e.question.answer });
    else if (e.kind === 'plan' && e.edit) this.#emit({ type: 'plan_edit', by: e.by, version: this.board.planVersion, plan: this.#planSnapshot() });
    this.#saveSoon();
    this.#pump();
  }

  #planSnapshot() {
    return { stages: this.board.stages.map((s) => ({ ...s })), tasks: this.board.tasks.map((t) => ({ ...t, depends_on: [...t.depends_on] })) };
  }

  // One CLI turn through the concurrency gates (tool-exclusive / shared-injection first, then global).
  async runTurn(member, prompt, opts = {}) {
    const keys = [`tool:${member.tool.id}`, `inject:${member.tool.id}`, 'global'].filter((k) => this.gates.has(k));
    for (const k of keys) await this.gates.get(k).acquire();
    try {
      if (this.stopped) return { ok: false, text: '', error: 'stopped', stopped: true };
      const bridgeEnv = this.server ? { GC_URL: this.server.url, GC_TOKEN: this.server.token } : {};
      const r = await member.turn(prompt, { ...opts, env: { ...bridgeEnv, ...this.extraEnv, ...(opts.env ?? {}) } });
      if (member.stopReason || this.stopped) r.stopped = true;
      return r;
    } finally {
      for (const k of keys.reverse()) this.gates.get(k).release();
    }
  }

  // ---- kickoff / lead / plan -------------------------------------------------------------------
  // The request as members read it: a later one also says what the team has already done.
  #request({ report = false } = {}) {
    if (!this.earlier) return this.task;
    const about = report && this.earlier.report ? `\nThe report on it:\n${clip(this.earlier.report, 4000)}` : '';
    return `${this.task}\n\n(This is a follow-up. The team has already finished an earlier request, and its result is in every member's folder: ${clip(this.earlier.task, 600)}${about})`;
  }

  async #kickoff() {
    this.#phase('kickoff');
    const team = this.usableNames();
    await Promise.all(
      team.map(async (name) => {
        const m = this.members.get(name);
        const r = await this.runTurn(m, P.kickoffPrompt({ task: this.#request(), me: m.spec, team, specs: this.#specsOf(team), language: this.language, wsMode: this.ws.mode, userNotes: this.userNotes, roles: this.roles }), { label: 'kickoff', reported: hasJson });
        if (r.stopped) return;
        if (!r.ok) {
          if (r.limited) this.#warn(`${name}: every account is out of usage; skipped the kickoff.`);
          else this.#markFailed(name, r.error || 'kickoff failed');
          return;
        }
        const data = extractJson(r.text) ?? { understanding: clip(r.text, 800), approach: '', preferred_roles: [], lead_vote: '', notes: '' };
        this.kickoffs[name] = data;
        this.#emit({ type: 'kickoff', member: name, data });
      }),
    );
    if (this.stopped) throw new Error('stopped');
    if (!this.usableNames().length) throw new Error('No usable team member (all failed or are out of usage).');
  }

  #specsOf(names) {
    return this.specs().filter((s) => names.includes(s.name));
  }

  #elect() {
    const usable = this.usableNames();
    const votes = {};
    for (const n of usable) {
      const v = resolveMember(usable, this.kickoffs[n]?.lead_vote);
      if (v) votes[v] = (votes[v] ?? 0) + 1;
    }
    let lead;
    if (this.team.lead !== 'auto' && usable.includes(this.team.lead)) lead = this.team.lead;
    else {
      if (this.team.lead !== 'auto') this.#warn(`The configured lead ${this.team.lead} is unavailable; electing a lead by vote.`);
      lead = usable.reduce((best, n) => ((votes[n] ?? 0) > (votes[best] ?? 0) ? n : best), usable[0]);
    }
    this.#setLead(lead, votes, this.team.lead !== 'auto' && lead === this.team.lead ? 'fixed' : 'votes');
  }

  // The user's own skills, from every tool they use, copied into the session for all members.
  #gatherSkills() {
    const o = this.skillOpts ?? {};
    try {
      const found = findSkills(this.root, { ...o, home: o.home ?? this.userHome ?? undefined });
      const skills = snapshotSkills(found, path.join(this.sessionDir, 'skills'), { warn: (w) => this.#warn(w) });
      if (skills.length) this.#emit({ type: 'skills', skills: skills.map((s) => ({ name: s.name, source: s.source })) });
      return skills;
    } catch (e) {
      this.#warn(`Could not gather your skills: ${e.message}`);
      return [];
    }
  }

  // full: everyone weighs in and votes. auto/quick: no kickoff; the configured lead, or the first
  // usable member, drafts the plan straight away.
  async #chooseLead({ quick = false } = {}) {
    if (this.team.planning === 'full' && !quick) {
      if (!Object.keys(this.kickoffs).length) await this.#kickoff();
      return this.#elect();
    }
    const usable = this.usableNames();
    if (!usable.length) throw new Error('No usable team member (all failed or are out of usage).');
    const fixed = this.team.lead !== 'auto' && usable.includes(this.team.lead);
    if (this.team.lead !== 'auto' && !fixed) this.#warn(`The configured lead ${this.team.lead} is unavailable; ${usable[0]} leads instead.`);
    this.#setLead(fixed ? this.team.lead : usable[0], null, fixed ? 'fixed' : 'auto');
  }

  // Compare mode: one "solve it on your own" task per member, then the lead's comparison.
  #comparePlan() {
    if (this.ws.mode !== 'git') throw new Error('Compare mode needs a git repository with at least one commit: each member solves the request in its own worktree.');
    const solvers = this.usableNames();
    const tasks = solvers.map((n, i) => ({
      id: `t${i + 1}`,
      title: `Solve it your own way (${n})`,
      description: `Solve the whole request on your own. Do not look at your teammates' work and do not split the work: everyone solves it independently, and the lead keeps the best solution. Make yours complete and runnable, and say in your summary how to try it.`,
      stage: 's1',
      owner: n,
      depends_on: [],
    }));
    tasks.push({ id: 'compare', title: 'Compare the solutions and keep the best', description: 'Judge every solution; only the winner is integrated.', stage: 's2', owner: this.state.lead, depends_on: tasks.map((t) => t.id) });
    const plan = normalizePlan({ stages: [{ id: 's1', name: 'Solve' }, { id: 's2', name: 'Compare' }], tasks }, this.usableNames());
    this.board.setPlan(plan, { by: this.state.lead, final: true });
    this.#emit({ type: 'plan_final', plan: this.#planSnapshot(), dissent: [], rationale: `Compare mode: ${solvers.join(', ')} each solve the request independently; ${this.state.lead} keeps the best solution.` });
  }

  // Compare turn ended: read the winner from the lead's answer (else keep the lead's own solution).
  #takeWinner(lead, r) {
    const solvers = this.board.tasks.filter((t) => t.id !== 'compare').map((t) => t.owner);
    const o = r.ok ? extractJson(r.text) ?? {} : {};
    let winner = solvers.includes(o.winner) ? o.winner : null;
    if (!winner) {
      if (!r.ok) return;
      this.#warn(`The lead (${lead}) named no valid winner; keeping its own solution.`);
      winner = solvers.includes(lead) ? lead : solvers[0];
    }
    this.winner = { member: winner, ranking: Array.isArray(o.ranking) ? o.ranking.map(String) : [], why: String(o.why ?? '') };
    this.#emit({ type: 'compared', member: lead, winner, ranking: this.winner.ranking, why: this.winner.why });
    this.board.updateTask('system', 'compare', { status: 'done', summary: `Kept ${winner}'s solution${this.winner.why ? `: ${this.winner.why}` : '.'}` });
  }

  #solutionsReport() {
    if (!this.compare) return '';
    const win = this.winner?.member ?? this.state.lead;
    const rows = this.board.tasks
      .filter((t) => t.id !== 'compare')
      .map((t) => `| ${t.owner}${t.owner === win ? ' ★ kept' : ''} | ${this.members.get(t.owner)?.tool.id ?? ''} | \`${this.ws.branches[t.owner] ?? ''}\` | ${t.status} | ${clip(t.summary ?? '', 160).replace(/\|/g, '\\|')} |`);
    return `\n## Solutions\n\nEvery member solved the request on its own; ${win}'s solution was kept${this.winner?.why ? ` (${this.winner.why})` : ''}. The others stay on their branches.\n\n| Member | Tool | Branch | Task | Summary |\n| --- | --- | --- | --- | --- |\n${rows.join('\n')}\n`;
  }

  // Should teammates review the draft and talk it over with the lead? Whenever there are teammates,
  // except with planning "quick".
  #wantsReview() {
    return this.usableNames().length >= 2 && this.team.planning !== 'quick';
  }

  // Next lead when the current one is gone: first usable member in team order.
  nextLead(exclude = this.state.lead) {
    return this.usableNames().find((n) => n !== exclude && !this.pausedMembers.has(n)) ?? null;
  }

  #handoverLead(reason) {
    const old = this.state.lead;
    const next = this.nextLead(old);
    if (!next) return false;
    this.#setLead(next, null, reason);
    const why = reason === 'exhausted' ? 'out of usage' : reason === 'user' ? 'changed by the user' : 'failed';
    this.board.addMessage({ from: 'gathercode', to: next, text: `[GatherCode] ${old} can no longer lead (${why}), so you (${next}) are now the lead. Check board_view and organize the remaining work.` });
    return true;
  }

  setLead(name) {
    if (!this.#usable(name)) return false;
    this.#setLead(name, null, 'user');
    return true;
  }

  async #leadPlanTurn(label, round, makePrompt) {
    let parseFailures = 0;
    for (;;) {
      if (this.stopped) throw new Error('stopped');
      const lead = this.state.lead;
      const m = this.members.get(lead);
      const remind = parseFailures ? '\n\nIMPORTANT: your last answer had no readable plan JSON. End with the ```json block exactly as specified.' : '';
      const r = await this.runTurn(m, makePrompt(lead) + remind, { label, reported: hasJson });
      if (r.stopped) throw new Error('stopped');
      if (!r.ok) {
        if (!r.limited) this.#markFailed(lead, r.error || `${label} failed`);
        const next = this.nextLead(lead);
        if (!next) throw new Error('No lead available to write the plan (every member failed or is out of usage).');
        this.#setLead(next, null, r.limited ? 'exhausted' : 'failed');
        continue;
      }
      const raw = extractJson(r.text);
      const plan = normalizePlan(raw, this.usableNames());
      if (plan) {
        for (const w of plan.warnings) this.#warn(`Plan cleanup: ${w}`);
        const size = ['small', 'medium', 'large'].includes(raw.size ?? raw.plan?.size) ? (raw.size ?? raw.plan?.size) : null;
        return { plan, size, rationale: String(raw.rationale ?? raw.plan?.rationale ?? '') };
      }
      if (++parseFailures >= 2) throw new Error(`Could not read a plan from the lead's (${lead}) reply.`);
      this.#warn(`Could not read plan JSON from the lead's (${lead}) reply; asking again.`);
    }
  }

  async #review(name, plan, round, earlier = null) {
    const m = this.members.get(name);
    const team = this.usableNames();
    const r = await this.runTurn(
      m,
      P.planReviewPrompt({ task: this.#request(), me: m.spec, team, lead: this.state.lead, planText: planToText(plan), planJson: JSON.stringify({ stages: plan.stages, tasks: plan.tasks }, null, 2), round, language: this.language, roles: this.roles, earlier }),
      { label: 'plan_review', reported: hasJson },
    );
    if (!r.ok) {
      if (!r.stopped) this.#warn(`${name}'s plan review failed; counting it as an abstention this round.`);
      return null;
    }
    const o = extractJson(r.text) ?? {};
    const verdict = o.verdict === 'object' ? 'object' : 'agree';
    const comments = String(o.comments ?? (o.verdict ? '' : clip(r.text, 600)));
    this.#emit({ type: 'plan', by: name, round, verdict, plan: null, comments, to: this.state.lead });
    return { member: name, verdict, comments };
  }

  async #negotiate() {
    this.#phase('planning');
    let round = 1;
    const team = () => this.usableNames();
    let { plan, rationale, size } = await this.#leadPlanTurn('plan_draft', round, (lead) =>
      P.planDraftPrompt({ task: this.#request({ report: true }), me: this.members.get(lead).spec, team: team(), specs: this.#specsOf(team()), kickoffs: this.kickoffs, language: this.language, wsMode: this.ws.mode, userNotes: this.userNotes, planning: this.team.planning, roles: this.roles }),
    );
    this.#emit({ type: 'plan', by: this.state.lead, round, verdict: 'draft', plan, comments: rationale, size });
    let dissent = [];
    let earlier = null; // what the reviewers and the lead said in the round before
    for (;;) {
      if (!this.#wantsReview()) break;
      const reviewers = team().filter((n) => n !== this.state.lead);
      const reviews = (await Promise.all(reviewers.map((n) => this.#review(n, plan, round, earlier)))).filter(Boolean);
      if (this.stopped) throw new Error('stopped');
      const objections = reviews.filter((r) => r.verdict === 'object');
      if (!objections.length) break;
      if (round >= this.team.maxPlanRounds) {
        dissent = objections.map(({ member, comments }) => ({ member, comments }));
        break;
      }
      round++;
      const planJson = JSON.stringify({ stages: plan.stages, tasks: plan.tasks }, null, 2);
      ({ plan, rationale } = await this.#leadPlanTurn('plan_revise', round, (lead) =>
        P.planRevisePrompt({ task: this.#request(), me: this.members.get(lead).spec, team: team(), planJson, objections, agreed: reviews.filter((r) => r.verdict === 'agree'), round, language: this.language, userNotes: this.userNotes }),
      ));
      earlier = { rationale, reviews };
      this.#emit({ type: 'plan', by: this.state.lead, round, verdict: 'revised', plan, comments: rationale });
    }
    this.board.setPlan(plan, { by: this.state.lead, final: true });
    this.#assignReviewers();
    this.#emit({ type: 'plan_final', plan: this.#planSnapshot(), dissent, rationale });
  }

  async #afterPlan() {
    if (this.team.approvePlan && !this.unattended) {
      this.#phase('awaiting_approval');
      this.#emit({ type: 'approval_needed', plan: this.#planSnapshot(), gate: this.team.gate, pr: this.team.pr });
      return this.state;
    }
    if (this.team.gate) this.#warn(`The team's gate (${this.team.gate}) runs in each member's folder when a task is marked done.`);
    if (this.team.pr) this.#warn('When the run ends, the integration branch is pushed to origin and a pull request is opened (pr in team.json).');
    return this.run();
  }

  async approve(feedback = '') {
    if (this.state.phase !== 'awaiting_approval') return this.state;
    const fb = String(feedback ?? '').trim();
    if (!fb) return this.run();
    this.#phase('planning');
    this.userNotes.push(fb);
    try {
      const planJson = JSON.stringify(this.#planSnapshot(), null, 2);
      const { plan, rationale } = await this.#leadPlanTurn('approve_revise', 0, (lead) =>
        P.approveRevisePrompt({ task: this.#request(), me: this.members.get(lead).spec, team: this.usableNames(), planJson, feedback: fb, language: this.language }),
      );
      this.board.setPlan(plan, { by: this.state.lead, final: true });
      this.#assignReviewers();
      this.#emit({ type: 'plan', by: this.state.lead, round: 'user', verdict: 'revised', plan, comments: rationale });
      this.#emit({ type: 'plan_final', plan: this.#planSnapshot(), dissent: [], rationale });
      return await this.#afterPlan();
    } catch (e) {
      if (!this.stopped) this.#fail(e);
      return this.state;
    }
  }

  // ---- run loop ----------------------------------------------------------------------------------
  run() {
    if (this.state.phase !== 'running') this.#phase('running');
    for (const m of this.pendingMail.splice(0)) this.board.addMessage({ from: 'user', to: this.board.members.includes(m.to) ? m.to : this.state.lead, text: m.text });
    this.#saveNow();
    this.#pump();
    return this.settled();
  }

  #pump() {
    if (this.pumping) {
      this.pumpAgain = true;
      return;
    }
    this.pumping = true;
    try {
      do {
        this.pumpAgain = false;
        if (this.state.phase === 'running' && !this.directing) this.#pumpOnce();
      } while (this.pumpAgain);
    } finally {
      this.pumping = false;
    }
  }

  #pumpOnce() {
    if (this.finishRequested) {
      if (this.busy.size === 0) this.#finish();
      return;
    }
    this.#assignReviewers();
    this.#settleReviews();
    for (const name of this.usableNames()) {
      if (this.busy.has(name) || this.waitingAccount.has(name) || this.pausedMembers.has(name)) continue;
      const job = this.#nextJob(name);
      if (job) this.#launch(name, job);
    }
    if (this.busy.size === 0) this.#idleCheck();
  }

  #sig() {
    return JSON.stringify([this.board.planVersion, this.board.tasks.map((t) => [t.id, t.status, t.owner]), this.usableNames()]);
  }

  #orphans() {
    return this.board.tasks
      .filter((t) => (t.status === 'pending' || t.status === 'in_progress') && !this.#usable(t.owner))
      .map((t) => ({ id: t.id, title: t.title, owner: t.owner, why: this.failed.has(t.owner) ? 'failed' : `out of usage, resumes ${hhmm(this.members.get(t.owner)?.exhaustedUntil())}` }));
  }

  #leadDuty() {
    const proposals = this.board.pendingProposals().filter((p) => !this.presented.has(p.id));
    const orphans = this.#orphans().filter((o) => !this.orphanNotified.has(`${o.id}:${o.owner}`));
    const finishCheck = allSettled(this.board) && this.busy.size === 0 && this.finishSig !== this.#sig();
    const stall = this.stall.pending;
    if (!proposals.length && !orphans.length && !finishCheck && !stall) return null;
    return { kind: 'lead', proposals, orphans, finishCheck, stall };
  }

  #readyFor(name) {
    return this.board.tasks.filter(
      (t) =>
        t.owner === name &&
        t.status === 'pending' &&
        t.depends_on.every((d) => {
          const dt = this.board.getTask(d);
          // in git mode wait until the dependency owner's turn has ended (and been committed)
          return dt?.status === 'done' && (this.ws.mode !== 'git' || dt.owner === name || !this.busy.has(dt.owner));
        }),
    );
  }

  #nextJob(name) {
    if (name === this.state.lead) {
      const duty = this.#leadDuty();
      if (duty) return duty;
    }
    if (this.board.tasks.some((t) => t.owner === name && t.status === 'review' && !this.#check(t.id).gatePassed)) return { kind: 'gate' };
    const reviews = this.#reviewsFor(name);
    if (reviews.length) return { kind: 'review', tasks: reviews.map((t) => t.id) };
    const ready = this.#readyFor(name);
    if (ready.length) return { kind: 'work', tasks: ready.map((t) => t.id) };
    const unread = this.board.unread(name);
    if (!unread.length) return null;
    const fromUser = unread.some((m) => m.from === 'user');
    if (fromUser || (this.msgWakes.get(name) ?? 0) < this.team.msgWakeCap) return { kind: 'messages', count: unread.length, fromUser };
    if (!this.capNotified.has(name)) {
      this.capNotified.add(name);
      this.#emit({ type: 'wake_capped', member: name, cap: this.team.msgWakeCap });
      if (name !== this.state.lead && this.state.lead)
        this.board.addMessage({ from: 'gathercode', to: this.state.lead, text: `[GatherCode] ${name} was woken by messages ${this.team.msgWakeCap} times in a row without task progress, so messages no longer wake them. If a conversation is going in circles, settle it.` });
    }
    return null;
  }

  #launch(name, job) {
    this.busy.set(name, job);
    if (job.kind === 'work' || job.kind === 'review' || (job.kind === 'messages' && job.fromUser)) {
      this.msgWakes.set(name, 0);
      this.capNotified.delete(name);
    } else if (job.kind === 'messages') this.msgWakes.set(name, (this.msgWakes.get(name) ?? 0) + 1);
    if (job.kind === 'lead') {
      for (const p of job.proposals) this.presented.add(p.id);
      for (const o of job.orphans) this.orphanNotified.add(`${o.id}:${o.owner}`);
      if (job.finishCheck) this.finishSig = this.#sig();
      if (job.stall) this.stall.pending = '';
    }
    const p = (async () => {
      try {
        await this.#execute(name, job);
      } catch (e) {
        this.#warn(`${name}: ${e.message}`);
      } finally {
        this.busy.delete(name);
        this.waitingAccount.clear();
        this.jobs.delete(p);
        this.#saveSoon();
        this.#pump();
      }
    })();
    this.jobs.add(p);
  }

  async #execute(name, job) {
    if (job.kind === 'gate') return void (await this.#checkDone(name));
    const m = this.members.get(name);
    const team = this.usableNames();
    const lead = this.state.lead;
    let prompt;
    let label = job.kind;
    const comparing = this.compare && job.kind === 'work' && job.tasks.includes('compare');
    if (comparing) {
      label = 'compare';
      const solutions = this.board.tasks.filter((t) => t.id !== 'compare').map((t) => ({ member: t.owner, tool: this.members.get(t.owner)?.tool.id ?? '', task: t.id, status: t.status, branch: this.ws.branches[t.owner], summary: t.summary }));
      prompt = P.comparePrompt({ me: m.spec, team, task: this.task, solutions, language: this.language });
      this.#emit({ type: 'work_tasks', member: name, turn: m.turns + 1, tasks: ['compare'] });
    } else if (job.kind === 'work') {
      let merged = [];
      let conflicts = [];
      // compare mode: solutions stay independent, nobody merges another's work
      if (this.ws.mode === 'git' && !this.compare) ({ merged, conflicts } = await this.#mergeDeps(name, job.tasks));
      const tasks = job.tasks.map((id) => this.board.getTask(id)).filter(Boolean);
      const helpers = this.extraAgents[name] ?? [];
      const feedback = Object.fromEntries(tasks.filter((t) => this.feedback.has(t.id)).map((t) => [t.id, this.feedback.get(t.id)]));
      prompt = P.workPrompt({ me: m.spec, team, lead, tasks, board: this.board, merged, conflicts, helpers, language: this.language, retry: tasks.some((t) => (this.taskAttempts.get(t.id) ?? 0) > 0 || this.feedback.has(t.id)), feedback, gate: this.team.gate, roles: this.roles });
      this.#emit({ type: 'work_tasks', member: name, turn: m.turns + 1, tasks: job.tasks });
    } else if (job.kind === 'review') {
      const tasks = job.tasks.map((id) => this.board.getTask(id)).filter(Boolean);
      const earlier = Object.fromEntries(tasks.map((t) => [t.id, (this.checks.get(t.id)?.reviews ?? []).filter((x) => x.verdict === 'changes').map((x) => `${x.by}: ${x.notes}`)]));
      prompt = P.reviewPrompt({ me: m.spec, team, lead, tasks, board: this.board, gate: this.team.gate, mode: this.ws.mode, language: this.language, earlier, roles: this.roles });
    } else if (job.kind === 'messages') {
      prompt = P.messagesPrompt({ me: m.spec, team, lead, count: job.count, fromUser: job.fromUser, myTasks: this.board.tasks.filter((t) => t.owner === name), language: this.language });
    } else {
      const duties = [job.proposals.length && 'proposals', job.orphans.length && 'orphans', job.finishCheck && 'finish', job.stall && 'stall'].filter(Boolean);
      label = `lead:${duties.join('+')}`;
      const exhausted = this.specs().filter((s) => this.members.get(s.name)?.status === 'exhausted').map((s) => `${s.name} resumes ${hhmm(this.members.get(s.name).exhaustedUntil())}`);
      prompt = P.leadPrompt({ me: m.spec, team, task: this.#request(), board: this.board, proposals: job.proposals, orphans: job.orphans, finishCheck: job.finishCheck, stall: job.stall, exhausted, language: this.language });
    }
    // when is this turn's job handed in? Then a server the member left running does not hold the turn.
    const status = (id) => this.board.getTask(id)?.status;
    const reported = comparing
      ? hasJson
      : job.kind === 'work'
        ? () => job.tasks.every((id) => !['pending', 'in_progress'].includes(status(id)))
        : job.kind === 'review'
          ? () => job.tasks.every((id) => status(id) !== 'review')
          : job.kind === 'lead'
            ? (t) => !job.finishCheck || hasJson(t)
            : undefined;
    const r = await this.runTurn(m, prompt, { label, reported });
    const left = this.ws.mode === 'git' && this.openMerges.has(name) ? filesWithMarkers(this.ws.dirs[name], this.openMerges.get(name)) : [];
    if (left.length) this.#markersLeft(name, job, left);
    else if (this.ws.mode === 'git') {
      await commitAll(this.ws.dirs[name], `gathercode(${name}): ${label}`, this.ws.injectors[name]);
      this.openMerges.delete(name);
    }
    const back = r.stopped ? new Set() : await this.#checkDone(name);
    if (job.kind === 'review' && r.ok) this.#noVerdict(name, job.tasks);
    if (comparing && !r.stopped && this.board.getTask('compare')?.status !== 'done') this.#takeWinner(name, r);
    this.#afterTurn(name, job, r, back);
  }

  // ---- checks: the gate and reviews ----------------------------------------------------------------
  #check(id) {
    if (!this.checks.has(id)) this.checks.set(id, { gate: [], gatePassed: false, reviews: [], noVerdict: 0 });
    return this.checks.get(id);
  }

  // What happens when the owner marks `t` done (null: it is done right away).
  #needsCheck(t) {
    const parts = [];
    if (this.team.gate) parts.push(`GatherCode runs the gate (${this.team.gate}) when your turn ends`);
    const r = this.#reviewerFor(t);
    if (r) parts.push(`${parts.length ? 'then ' : ''}${r} reviews it`);
    return parts.length ? parts.join(', ') : null;
  }

  // Someone who can review t, preferring another tool than the owner's and the lightest load.
  #pickReviewer(t, { otherToolOnly }) {
    const tool = (n) => this.members.get(n)?.tool.id;
    const load = (n) => this.board.tasks.filter((x) => x.review_by === n).length;
    const all = this.usableNames().filter((n) => n !== t.owner);
    const other = all.filter((n) => tool(n) !== tool(t.owner));
    const pool = otherToolOnly || other.length ? other : all;
    return [...pool].sort((a, b) => load(a) - load(b))[0] ?? null;
  }

  #reviewerFor(t) {
    if (!t.review_by || t.review_by === t.owner || !this.members.has(t.review_by)) return null;
    if (this.#usable(t.review_by)) return t.review_by;
    // the reviewer cannot work now: hand the review to someone who can
    const r = this.#pickReviewer(t, { otherToolOnly: false });
    if (r) this.board.setReviewer(t.id, r);
    return r;
  }

  // crossReview: every task without a reviewer gets one on another tool, when the team has one.
  #assignReviewers() {
    if (!this.team?.crossReview || this.compare) return;
    for (const t of this.board.tasks) {
      if (t.review_by || !['pending', 'in_progress'].includes(t.status)) continue;
      const r = this.#pickReviewer(t, { otherToolOnly: true });
      if (r) this.board.setReviewer(t.id, r);
    }
  }

  // Tasks waiting for a review nobody can give count as done.
  #settleReviews() {
    for (const t of this.board.tasks) {
      if (t.status !== 'review' || !this.#check(t.id).gatePassed || this.#reviewerFor(t)) continue;
      this.board.updateTask('system', t.id, { status: 'done' });
    }
  }

  #reviewsFor(name) {
    return this.board.tasks.filter((t) => t.status === 'review' && this.#check(t.id).gatePassed && this.#reviewerFor(t) === name);
  }

  // After a member's turn: run the gate for the tasks it marked done. → ids sent back to it.
  async #checkDone(name) {
    const due = this.board.tasks.filter((t) => t.owner === name && t.status === 'review' && !this.#check(t.id).gatePassed);
    const back = new Set();
    if (!due.length) return back;
    for (const t of due) this.feedback.delete(t.id);
    const cmd = this.team.gate;
    if (cmd) {
      const r = await runGate(cmd, {
        cwd: this.ws.dirs[name] ?? this.root,
        timeoutMs: this.team.gateTimeoutMin * 60_000,
        sandbox: this.team.sandbox ? ({ command: c, args, cwd }) => wrapForSandbox({ command: c, args, cwd, top: this.ws.top ?? this.root, name: this.#containerName('gate', name), cfg: this.sandboxCfg }) : null,
        onStart: (c) => (this.gateChildren.add(c), c.on('close', () => this.gateChildren.delete(c))),
      });
      if (this.stopped) return back;
      for (const t of due) this.#check(t.id).gate.push({ ok: r.ok, code: r.code, ms: r.ms });
      this.#emit({ type: 'gate', member: name, tasks: due.map((t) => t.id), ok: r.ok, code: r.code, tail: r.tail, command: cmd, ms: r.ms });
      if (!r.ok) {
        for (const t of due) {
          if (this.board.getTask(t.id)?.status !== 'review') continue;
          this.board.updateTask('system', t.id, { status: 'in_progress' });
          this.feedback.set(t.id, `the gate (${cmd}) failed after you marked it done${r.timedOut ? ' (it ran too long)' : r.code != null ? ` (exit ${r.code})` : ''}. Fix what it reports, run it yourself, then mark the task done again. Its output ends with:\n${r.tail || '(no output)'}`);
          back.add(t.id);
        }
        this.#requeue([...back], { countAttempt: true, why: (n) => `the gate (${cmd}) failed ${n} times` });
        return back;
      }
    }
    for (const t of due) {
      if (this.board.getTask(t.id)?.status !== 'review') continue;
      this.#check(t.id).gatePassed = true;
      if (!this.#reviewerFor(t)) this.board.updateTask('system', t.id, { status: 'done' });
    }
    return back;
  }

  #verdict(me, t, verdict, notes) {
    const c = this.#check(t.id);
    c.reviews.push({ by: me, verdict, notes });
    c.noVerdict = 0;
    this.#emit({ type: 'review', member: me, task: t.id, owner: t.owner, verdict, notes });
    if (verdict === 'approve') this.board.updateTask('system', t.id, { status: 'done' });
    else {
      c.gatePassed = false;
      const rounds = c.reviews.filter((x) => x.verdict === 'changes').length;
      if (rounds >= MAX_REVIEW_ROUNDS) this.board.updateTask('system', t.id, { status: 'blocked', summary: `${t.summary ? `${t.summary} · ` : ''}GatherCode: ${me} asked for changes ${rounds} times; settle it.` });
      else {
        this.feedback.set(t.id, `${me} reviewed it and asked for changes: ${notes}`);
        this.board.updateTask('system', t.id, { status: 'pending' });
      }
    }
    this.#saveSoon();
    this.#pump();
    return { ok: true };
  }

  // A review turn ended: tasks still waiting on this reviewer got no verdict.
  #noVerdict(name, ids) {
    for (const id of ids) {
      const t = this.board.getTask(id);
      if (!t || t.status !== 'review' || t.review_by !== name) continue;
      const c = this.#check(id);
      c.noVerdict++;
      if (c.noVerdict < MAX_NO_VERDICT) continue;
      c.reviews.push({ by: name, verdict: 'none', notes: '' });
      this.#warn(`${name} gave no review verdict for ${id} after ${c.noVerdict} turns; counting it as done.`);
      this.board.updateTask('system', id, { status: 'done' });
    }
  }

  // "## Checks" for the report: what GatherCode itself saw, task by task.
  #checksReport() {
    const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\s+/g, ' ');
    const rows = [];
    for (const t of this.board.tasks) {
      const c = this.checks.get(t.id);
      if (!c || (!c.gate.length && !c.reviews.length)) continue;
      const g = c.gate;
      const gate = !g.length ? '—' : g.at(-1).ok ? `passed${g.length > 1 ? ` on try ${g.length}` : ''}` : `failed ${g.length} time${g.length > 1 ? 's' : ''}`;
      const last = c.reviews.at(-1);
      const asked = c.reviews.filter((x) => x.verdict === 'changes').length;
      const review = !last ? '—' : last.verdict === 'approve' ? `approved by ${last.by}${asked ? ` after ${asked} round${asked > 1 ? 's' : ''} of changes` : ''}` : last.verdict === 'none' ? `no verdict from ${last.by}` : `changes asked by ${last.by}: ${clip(last.notes, 120)}`;
      rows.push(`| ${cell(t.id)} | ${cell(t.owner)} | ${cell(t.status)} | ${cell(gate)} | ${cell(review)} |`);
    }
    if (!rows.length) return '';
    return `\n## Checks\n\nRecorded by GatherCode${this.team.gate ? `; gate: \`${this.team.gate}\`` : ''}.\n\n| Task | Owner | Status | Gate | Review |\n| --- | --- | --- | --- | --- |\n${rows.join('\n')}\n`;
  }

  async #mergeDeps(name, taskIds) {
    const owners = [];
    for (const id of taskIds)
      for (const d of this.board.getTask(id)?.depends_on ?? []) {
        const o = this.board.getTask(d)?.owner;
        if (o && o !== name && this.ws.branches[o] && !owners.includes(o)) owners.push(o);
      }
    const merged = [];
    const conflicts = [];
    const dir = this.ws.dirs[name];
    // a merge left unresolved last turn: finish that one first
    if (this.openMerges.has(name)) {
      const left = filesWithMarkers(dir, this.openMerges.get(name));
      if (left.length) return { merged, conflicts: left };
      if (await mergeInProgress(dir)) await commitAll(dir, `gathercode(${name}): merge`, this.ws.injectors[name]);
      this.openMerges.delete(name);
    }
    if (!owners.length) return { merged, conflicts };
    const inj = this.ws.injectors[name];
    await inj.restoreAll();
    try {
      for (const o of owners) {
        const r = await mergeBranch(dir, this.ws.branches[o]);
        this.#emit({ type: 'merge', member: name, from: o, ok: r.ok, conflicts: r.conflicts });
        if (r.ok) merged.push(o);
        else if (r.conflicts.length) {
          conflicts.push(...r.conflicts);
          this.openMerges.set(name, r.conflicts);
          break; // resolve this merge before the next one
        } else {
          await git(['merge', '--abort'], dir);
          this.#warn(`Could not merge ${o}'s work into ${name}: ${clip(r.error ?? '', 200)}`);
        }
      }
    } finally {
      await inj.reapply();
    }
    return { merged, conflicts };
  }

  #requeue(ids, { countAttempt, why = null }) {
    for (const id of ids) {
      const t = this.board.getTask(id);
      if (!t || !OPEN.has(t.status) || t.status === 'blocked') continue;
      const n = (this.taskAttempts.get(id) ?? 0) + (countAttempt ? 1 : 0);
      this.taskAttempts.set(id, n);
      if (n >= MAX_TASK_ATTEMPTS) this.board.updateTask('system', id, { status: 'blocked', summary: `${t.summary ? `${t.summary} · ` : ''}GatherCode: ${why ? why(n) : `assigned ${n} times but never marked done`}.` });
      else if (t.status !== 'pending') this.board.updateTask('system', id, { status: 'pending' });
    }
  }

  #afterTurn(name, job, r, back = new Set()) {
    const m = this.members.get(name);
    const tasks = job.kind === 'work' ? job.tasks : [];
    if (r.stopped) {
      this.#requeue(tasks, { countAttempt: false });
      if (job.kind === 'lead' && job.finishCheck) this.finishSig = null;
      return;
    }
    if (!r.ok) {
      if (job.kind === 'lead' && job.finishCheck) this.finishSig = null;
      if (job.kind === 'lead' && job.stall) this.stall.pending = job.stall;
      this.#requeue(tasks, { countAttempt: false });
      if (r.waiting) {
        this.waitingAccount.add(name);
        if (!this.waitWarned.has(name)) this.#warn(r.error);
        this.waitWarned.add(name);
        return;
      }
      if (r.limited) {
        if (r.resetAt) {
          this.#timer(r.resetAt - Date.now() + 500, () => this.#pump());
          this.#warn(`${name}: every account is out of usage (resumes ${hhmm(r.resetAt)}).`);
        } else {
          this.waitingAccount.add(name);
          this.#warn(`${name}: waiting, the usable accounts are in use by other members.`);
        }
        if (name === this.state.lead && r.resetAt) this.#handoverLead('exhausted');
        return;
      }
      const n = (this.failCount.get(name) ?? 0) + 1;
      this.failCount.set(name, n);
      if (n >= MAX_TURN_FAILURES) {
        this.#markFailed(name, r.error || 'repeated failures');
        if (name === this.state.lead) this.#handoverLead('failed');
      } else if (n === 1) this.#warn(`${name}'s turn failed, trying again: ${clip(r.error ?? '', 200)}`);
      return;
    }
    this.failCount.set(name, 0);
    this.waitWarned.delete(name);
    if (job.kind === 'work') this.#requeue(tasks.filter((id) => !back.has(id) && OPEN.has(this.board.getTask(id)?.status) && this.board.getTask(id)?.status !== 'blocked'), { countAttempt: true });
    if (job.kind === 'lead' && job.finishCheck) {
      const o = extractJson(r.text) ?? {};
      const goOn = o.decision === 'continue' && !allSettled(this.board);
      this.#emit({ type: 'lead_decision', member: name, decision: goOn ? 'continue' : 'finish', reason: String(o.reason ?? '') });
      if (!goOn) this.finishRequested = true;
    }
    // free the account for teammates who share it once this member has nothing left to do
    if (name !== this.state.lead && !this.board.tasks.some((t) => t.owner === name && OPEN.has(t.status))) m.release();
  }

  #stallReason() {
    return this.board.tasks
      .filter((t) => OPEN.has(t.status))
      .map((t) => {
        if (t.status === 'blocked') return `${t.id} (${t.owner}) is blocked: ${t.summary || 'no reason given'}`;
        if (!this.#usable(t.owner)) return `${t.id}'s owner ${t.owner} cannot work (${this.memberStatus(t.owner)})`;
        const bad = t.depends_on.filter((d) => ['failed', 'blocked'].includes(this.board.getTask(d)?.status));
        if (bad.length) return `${t.id} is waiting on unfinished ${bad.join(', ')}`;
        return `${t.id} (${t.owner}, ${t.status}) cannot start`;
      })
      .join('; ');
  }

  #idleCheck() {
    const usable = this.usableNames();
    if (!usable.length) {
      if (!this.specs().some((s) => !this.failed.has(s.name))) return this.#fail(new Error('Every team member failed; cannot continue.'));
      return this.#pause();
    }
    if (!usable.includes(this.state.lead) && this.#handoverLead(this.failed.has(this.state.lead) ? 'failed' : 'exhausted')) {
      this.pumpAgain = true;
      return;
    }
    if (allSettled(this.board)) {
      if (this.finishSig === this.#sig()) {
        this.finishRequested = true;
        this.pumpAgain = true;
      }
      return;
    }
    // open tasks only wait for members whose usage resets later: a reset timer will wake us
    const open = this.board.tasks.filter((t) => OPEN.has(t.status));
    if (open.every((t) => t.status !== 'blocked' && !this.failed.has(t.owner) && this.members.get(t.owner)?.status === 'exhausted' && !this.#usable(t.owner))) return;
    if (this.waitingAccount.size) return;
    const sig = this.#sig();
    if (this.stall.sig !== sig) this.stall = { sig, stage: 0, pending: '' };
    const lead = this.state.lead;
    if (this.stall.stage === 0) {
      this.stall.stage = 1;
      this.stall.pending = this.#stallReason();
      this.#emit({ type: 'stall', reason: this.stall.pending, stage: 'lead' });
      this.pumpAgain = true;
    } else if (this.stall.stage === 1 && !this.stall.pending) {
      this.stall.stage = 2;
      const reason = this.#stallReason();
      this.#emit({ type: 'stall', reason, stage: 'user' });
      if (this.unattended) {
        this.#warn(`The team is stuck and nobody is here to help, so the run stops. Continue later with: gathercode --resume ${this.id}`);
        this.stop();
        return;
      }
      this.board.ask({ from: lead, text: `The team is stuck: ${reason}. How should the stuck work be handled? (Your answer goes to the lead, ${lead}.)` });
    }
  }

  #pause() {
    const times = this.specs().filter((s) => !this.failed.has(s.name)).map((s) => this.members.get(s.name)?.exhaustedUntil()).filter(Boolean);
    const resumeAt = times.length ? Math.min(...times) : Date.now() + this.team.cooldownMin * 60_000;
    this.#phase('paused');
    this.#emit({ type: 'paused', resumeAt });
    if (this.team.waitForReset) this.#timer(resumeAt - Date.now() + 500, () => this.unpause());
    else this.#rest();
  }

  unpause() {
    if (this.state.phase !== 'paused') return;
    this.#phase('running');
    this.#emit({ type: 'resumed', at: Date.now() });
    this.#pump();
  }

  // ---- finish ------------------------------------------------------------------------------------
  async #finish() {
    if (this.finishing) return;
    this.finishing = true;
    this.#phase('finishing');
    try {
      let branch = null;
      let dir = this.root;
      const conflicts = [];
      if (this.ws.mode === 'git') {
        const integ = await createIntegration(this.ws);
        dir = integ.dir;
        branch = integ.branch;
        const keep = this.compare ? (this.winner?.member ?? this.state.lead) : null;
        for (const s of this.specs()) {
          if (keep && s.name !== keep) continue;
          const b = this.ws.branches[s.name];
          if (!b) continue;
          const r = await mergeBranch(integ.dir, b);
          this.#emit({ type: 'merge', member: 'integration', from: s.name, ok: r.ok, conflicts: r.conflicts });
          if (r.ok) continue;
          if (r.conflicts.length) {
            conflicts.push(...r.conflicts);
            const left = await this.#resolveConflicts(integ, s.name, r.conflicts);
            if (left.length) {
              // never commit conflict markers: leave this branch out and say so
              await git(['merge', '--abort'], integ.dir);
              this.unmerged.push({ member: s.name, branch: b, files: left });
              this.#warn(`Not integrated: ${s.name}'s branch ${b} (unresolved conflicts in ${left.join(', ')}). The report says how to merge it yourself.`);
            }
          } else {
            await git(['merge', '--abort'], integ.dir);
            this.#warn(`Could not integrate ${s.name}'s branch: ${clip(r.error ?? '', 200)}`);
          }
        }
      }
      const report = (await this.#summary({ branch, dir, conflicts })) + this.#checksReport() + this.#unmergedReport() + this.#solutionsReport();
      fs.mkdirSync(this.sessionDir, { recursive: true });
      const reportPath = path.join(this.sessionDir, this.round > 1 ? `REPORT-${this.round}.md` : 'REPORT.md');
      fs.writeFileSync(reportPath, report);
      this.report = clip(report, 8000);
      await this.#restoreInjected();
      const prUrl = this.team.pr && branch ? await this.#openPr({ branch, dir, report }) : null;
      this.#emit({ type: 'final', report, branch, dir, mode: this.ws.mode, reportPath, unmerged: this.unmerged, prUrl, round: this.round });
      this.hasResult = true;
      this.#phase('done');
    } catch (e) {
      this.#fail(e);
    } finally {
      this.#saveNow();
    }
    this.#nextInQueue();
  }

  // ---- after a result ------------------------------------------------------------------------------
  // What the user asks once there is a result: the team takes the next request, one member answers.
  #nextInQueue() {
    if (this.state.phase !== 'done' || this.directing || this.stopped || !this.queue.length) return;
    const { text, to } = this.queue.shift();
    const p = (to && this.members.has(to) ? this.#direct(to, text) : this.#nextRequest(text)).finally(() => {
      this.jobs.delete(p);
      this.#nextInQueue();
    });
    this.jobs.add(p);
  }

  // Members' folders brought to the result so far (and your own commits since).
  async #fromResult() {
    if (this.ws.mode !== 'git') return;
    await this.#restoreInjected();
    const kept = this.winner?.member;
    const apart = new Set([...this.unmerged.map((u) => u.member), ...(this.compare ? Object.keys(this.ws.branches).filter((n) => n !== kept) : [])]);
    for (const w of await startNextRound(this.ws, { apart })) this.#warn(w);
    this.unmerged = [];
    this.compare = false;
  }

  async #nextRequest(text) {
    this.earlier = { task: this.task, report: this.report };
    this.task = text;
    this.round++;
    this.hasResult = false;
    this.finishRequested = false;
    this.finishing = false;
    this.finishSig = null;
    this.stall = { sig: null, stage: 0, pending: '' };
    this.kickoffs = {};
    this.userNotes = [];
    for (const c of [this.taskAttempts, this.checks, this.feedback, this.openMerges, this.failCount, this.msgWakes, this.capNotified, this.presented, this.orphanNotified, this.waitWarned, this.waitingAccount]) c.clear();
    this.board.startOver();
    // a member that failed gets another chance with a new request
    for (const n of [...this.failed.keys()].filter((x) => this.members.has(x))) {
      this.failed.delete(n);
      this.board.members.push(n);
      this.#emit({ type: 'member_back', member: n });
    }
    this.#emit({ type: 'task_set', task: text, round: this.round });
    this.#phase('planning');
    try {
      await this.#fromResult();
      this.refreshTrust();
      if (this.team.planning === 'full') await this.#chooseLead();
      else if (!this.#usable(this.state.lead)) await this.#chooseLead({ quick: true });
      await this.#negotiate();
      return await this.#afterPlan();
    } catch (e) {
      if (!this.stopped) this.#fail(e);
    }
    return this.state;
  }

  async #direct(name, text) {
    const m = this.members.get(name);
    this.directing = name;
    this.#phase('running');
    try {
      await this.#fromResult();
      const r = await this.runTurn(m, P.directPrompt({ me: m.spec, task: this.#request(), text, mode: this.ws.mode, language: this.language }), { label: 'direct', reported: (t) => !!t.trim() });
      if (r.ok) this.#emit({ type: 'message', from: name, to: 'user', text: r.text.trim() || '(no answer)' });
      else if (!r.stopped) this.#warn(`${name} could not answer: ${clip(r.error ?? '', 300)}`);
      await this.#bringIn(name);
    } catch (e) {
      if (!this.stopped) this.#warn(`${name}: ${e.message}`);
    } finally {
      await this.#restoreInjected();
      m.release();
      this.directing = null;
      if (!this.stopped) this.#phase('done');
      this.#saveNow();
    }
  }

  // /merge: the result into the branch your folder is on. → { ok, text }
  async mergeResult({ squash = false } = {}) {
    if (!this.hasResult || this.state.phase !== 'done') return { ok: false, text: 'There is no result yet: the team is still working on it.' };
    if (this.ws.mode !== 'git') return { ok: false, text: 'Everyone worked in your folder (no git repository), so the result is already in your folder.' };
    const r = await mergeResult({ root: this.root, branch: resultBranch(this.id), task: this.task, squash: !!squash, merged: this.merged });
    if (r.ok) {
      this.merged = { into: r.into, tip: r.tip, squash: !!squash, at: Date.now() };
      this.#emit({ type: 'merged', into: r.into, files: r.files, squash: !!squash });
      this.#saveNow();
    }
    return { ok: r.ok, text: r.text };
  }

  // What one member changed after the result was there, into the result.
  async #bringIn(name) {
    if (this.ws.mode !== 'git') return;
    const { changed, conflicts } = await intoResult(this.ws, name, `gathercode(${name}): direct`);
    const { branch, worktree } = this.ws.integration;
    if (conflicts.length) {
      this.unmerged.push({ member: name, branch: this.ws.branches[name], files: conflicts });
      this.#warn(`${name}'s changes conflict with the result (${conflicts.join(', ')}) and stay on ${this.ws.branches[name]}.`);
    } else if (changed) {
      this.#emit({ type: 'result_changed', member: name, branch });
      if (this.prUrl) {
        const push = await git(['push', 'origin', `${branch}:${branch}`], worktree);
        if (push.code !== 0) this.#warn(`Could not push ${name}'s changes to the pull request: ${clip(push.stderr.trim(), 200)}`);
      }
    }
  }

  // The lead resolves an integration conflict. → files that still hold conflict markers ([] = merged).
  async #resolveConflicts(integ, from, files) {
    const lead = this.#usable(this.state.lead) ? this.state.lead : this.nextLead(null);
    if (!lead) {
      this.#warn('No member is available to resolve the integration conflicts.');
      return files;
    }
    const m = this.members.get(lead);
    const r = await this.runTurn(m, P.conflictPrompt({ me: m.spec, team: this.usableNames(), from, files, language: this.language }), { label: 'conflict', ephemeral: true, cwd: integ.dir });
    if (!r.ok) this.#warn(`The integration conflict-resolution turn failed: ${clip(r.error ?? '', 200)}`);
    const left = filesWithMarkers(integ.dir, files);
    if (!left.length) await finishMerge(integ.dir);
    return left;
  }

  // A member's turn ended with conflict markers still in its folder: commit nothing, send its tasks back.
  #markersLeft(name, job, files) {
    this.#warn(`${name} left conflict markers in ${files.join(', ')}; nothing was committed and its work goes back to it.`);
    for (const id of job.kind === 'work' ? job.tasks : []) {
      const t = this.board.getTask(id);
      if (!t) continue;
      if (['review', 'done'].includes(t.status)) this.board.updateTask('system', id, { status: 'in_progress' });
      this.feedback.set(id, `the merge of a teammate's work still has conflict markers in ${files.join(', ')}. Resolve them (keep both sides' intent) before anything else.`);
    }
  }

  #unmergedReport() {
    if (!this.unmerged.length) return '';
    const lines = this.unmerged.map((u) => `- ${u.member} (\`${u.branch}\`): conflicts in ${u.files.join(', ')}. Merge it yourself: \`git merge ${u.branch}\``);
    return `\n## Not integrated\n\nGatherCode left these branches out of the integration branch because their merge conflicts were not resolved:\n\n${lines.join('\n')}\n`;
  }

  // pr: push the integration branch and open a pull request with the GitHub CLI. → its URL, or null.
  async #openPr({ branch, dir, report }) {
    const fail = (why) => (this.#warn(`No pull request: ${why}`), null);
    if ((await git(['remote', 'get-url', 'origin'], this.root)).code !== 0) return fail('this repository has no git remote "origin". Push the branch and open it yourself.');
    const push = await git(['push', '-u', 'origin', `${branch}:${branch}`], dir);
    if (push.code !== 0) return fail(`could not push ${branch} (${clip((push.stderr || push.stdout).trim(), 200)}).`);
    if (this.prUrl) return this.prUrl; // a later request: the pull request that is there has it now
    const base = (await git(['rev-parse', '--abbrev-ref', 'HEAD'], this.root)).stdout.trim();
    const tasks = this.board.tasks.map((t) => `- ${t.id} ${t.title} (${t.owner}): ${t.status}${t.summary ? ` — ${clip(t.summary, 200)}` : ''}`).join('\n');
    const body = clip(`${this.task}\n\n## Tasks\n\n${tasks}\n\n${report}\n\n---\nOpened by GatherCode from session ${this.id}.`, 60_000);
    const file = path.join(this.sessionDir, 'PR.md');
    fs.writeFileSync(file, body);
    const args = ['pr', 'create', '--head', branch, '--title', clip(`GatherCode: ${this.task.replace(/\s+/g, ' ')}`, 120), '--body-file', file];
    if (base && base !== 'HEAD') args.push('--base', base);
    if (this.team.pr === 'draft') args.push('--draft');
    const r = await new Promise((resolve) => {
      let out = '';
      let child;
      try {
        child = spawnCli(this.gh.command, [...(this.gh.prefixArgs ?? []), ...args], { cwd: this.root });
      } catch (e) {
        return resolve({ code: null, out: e.message });
      }
      const timer = setTimeout(() => killTree(child), 120_000);
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (out += d));
      child.on('error', (e) => (out += e.message));
      child.on('close', (code) => (clearTimeout(timer), resolve({ code, out })));
    });
    const url = /https?:\/\/\S+/.exec(r.out)?.[0] ?? null;
    if (r.code !== 0 || !url) return fail(`gh pr create did not work (${clip(r.out.trim(), 200) || `exit ${r.code}`}). The branch ${branch} is pushed; open the pull request on GitHub, or install and sign in to the GitHub CLI (gh auth login).`);
    this.#emit({ type: 'pr', url, branch });
    this.prUrl = url;
    return url;
  }

  // What a member (or a task's owner) has changed so far, for /diff.
  // result: what /merge would bring into your branch.
  async diff(target) {
    if (target === 'result') {
      if (!this.hasResult) return 'There is no result yet. /diff <member|task> shows what one member has changed so far.';
      if (this.ws.mode !== 'git') return 'Everyone worked in your folder (no git repository), so the result is already there.';
      const { worktree, branch } = await createIntegration(this.ws);
      const from = (await git(['merge-base', 'HEAD', branch], this.root)).stdout.trim() || this.ws.start || this.ws.base;
      return `The result (${branch}), next to your branch\n\n${await diffAgainst(worktree, from, { maxChars: 60_000 })}`;
    }
    const t = this.board.getTask(String(target));
    const name = this.members.has(target) ? target : t?.owner;
    if (!name || !this.ws) return `No member or task named ${target}.`;
    if (this.ws.mode !== 'git') return 'Every member works in the same folder (no git repository), so there is no separate diff per member.';
    const body = await diffAgainst(this.ws.dirs[name], this.ws.base, { exclude: this.ws.injectors[name]?.paths() ?? [], maxChars: 60_000 });
    return `${t ? `${t.id} ${t.title}: ` : ''}${name}'s changes since the start\n\n${body}`;
  }

  async #summary({ branch, dir, conflicts }) {
    const fallback = () => `## Final report (auto-generated)\n\nRequest: ${this.task}\n\n${planToText(this.board)}\n\n${branch ? `Integration branch: ${branch}\nFolder: ${dir}` : `Folder: ${dir}`}\n`;
    for (let i = 0; i < 2; i++) {
      const lead = this.#usable(this.state.lead) ? this.state.lead : this.nextLead(null);
      if (!lead) break;
      if (lead !== this.state.lead) this.#setLead(lead, null, 'exhausted');
      const m = this.members.get(lead);
      const r = await this.runTurn(m, P.summaryPrompt({ me: m.spec, team: this.usableNames(), task: this.#request(), board: this.board, branch, dir, mode: this.ws.mode, conflicts, language: this.language }), { label: 'summary', reported: (t) => !!t.trim() });
      if (r.ok && r.text.trim()) return r.text.trim() + '\n';
      if (r.stopped) break;
    }
    return fallback();
  }

  // ---- user interaction --------------------------------------------------------------------------
  userMessage(text, to = null) {
    const t = String(text ?? '').trim();
    if (!t) return;
    this.#emit({ type: 'user_message', to, text: t });
    if (to) this.pausedMembers.delete(to);
    // while the plan waits for approval, plain text is a change request for the lead (same as the approval box)
    if (this.state.phase === 'awaiting_approval' && !to) return this.approve(t);
    if (['stopped', 'error'].includes(this.state.phase)) return this.#warn(`The team is ${this.state.phase === 'stopped' ? 'stopped' : 'stopped by an error'}, so nobody reads this. Continue with /resume, then send it again.`);
    // there is a result, or it is about to be there: this is the next thing to do
    if (['done', 'finishing'].includes(this.state.phase) || this.directing) {
      this.queue.push({ text: t, to });
      if (this.state.phase !== 'done') this.#emit({ type: 'note', text: `${this.directing ? `${this.directing} is still answering` : 'The team is finishing'}; this comes right after.` });
      return this.#nextInQueue();
    }
    if (['running', 'paused'].includes(this.state.phase) && this.board.members.length) {
      const target = to && this.board.members.includes(to) ? to : this.state.lead;
      this.board.addMessage({ from: 'user', to: target, text: to ? t : `[User instruction · whole team] ${t}` });
    } else if (to) this.pendingMail.push({ to, text: t });
    else this.userNotes.push(t);
  }

  answer(questionId, text) {
    return this.board.answer(questionId, text);
  }

  #requestPermission(member, toolName, input) {
    const id = `perm${++this.permSeq}`;
    if (this.unattended) {
      this.#emit({ type: 'permission_request', id, member, toolName, input, unattended: true });
      this.#emit({ type: 'permission_decided', id, decision: 'deny' });
      return Promise.resolve('deny');
    }
    return new Promise((resolve) => {
      this.pendingPerms.set(id, resolve);
      this.#emit({ type: 'permission_request', id, member, toolName, input });
    });
  }

  decidePermission(requestId, decision) {
    const resolve = this.pendingPerms.get(requestId);
    if (!resolve) return false;
    this.pendingPerms.delete(requestId);
    resolve(['allow', 'allow_session'].includes(decision) ? decision : 'deny');
    this.#emit({ type: 'permission_decided', id: requestId, decision });
    return true;
  }

  async #defineAgent(target, def) {
    const m = this.members.get(target);
    if (await writeAgentFile({ tool: m.tool, injector: this.ws.injectors[target], def })) return;
    (this.extraAgents[target] ??= []).push(def);
  }

  #handoff(name) {
    const mine = this.board.tasks.filter((t) => t.owner === name);
    const m = this.members.get(name);
    return [
      '[GatherCode handoff] The previous account ran out of usage, so the work continues in a new conversation. Pick up from the situation below.',
      `Request: ${this.#request()}`,
      `Your (${name}) tasks:\n${mine.map((t) => `- ${t.id} ${t.title} (${t.status})${t.summary ? `: ${t.summary}` : ''}`).join('\n') || '- (none)'}`,
      m?.history?.length ? `What you said most recently:\n${m.history.slice(-2).join('\n---\n')}` : '',
      `Board:\n${planToText(this.board)}`,
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  // Stop one member's current turn and keep it idle until the user messages it, or stop everything.
  stop(member = null) {
    if (member) {
      if (!this.members.has(member)) return false;
      this.pausedMembers.add(member);
      this.#emit({ type: 'member_paused', member });
      this.members.get(member).stop('user');
      return true;
    }
    if (this.state.phase === 'done' && !this.directing) return false; // nothing runs; the next request can still come
    this.stopped = true;
    for (const m of this.members.values()) m.stop('user');
    for (const c of this.gateChildren) killTree(c);
    for (const id of [...this.pendingPerms.keys()]) this.decidePermission(id, 'deny');
    if (!['done', 'error'].includes(this.state.phase)) this.#phase('stopped');
    return true;
  }

  switchAccount(member, accountName) {
    const m = this.members.get(member);
    if (!m) return { ok: false, error: `No such member: ${member}` };
    const acct = this.accounts.get(m.tool.id, accountName);
    if (!acct) return { ok: false, error: `Unregistered ${m.tool.id} account: ${accountName}` };
    const r = m.switchTo(acct);
    if (r.ok) this.#pump();
    return r;
  }

  // /attach: stop the member's turn, prepare its CLI for the user's terminal. → { command, args, cwd, env }
  async attachStart(name) {
    const m = this.members.get(name);
    if (!m) throw new Error(`No such member: ${name}`);
    if (m.status === 'running') {
      this.stop(name);
      for (let i = 0; i < 300 && m.status === 'running'; i++) await new Promise((r) => setTimeout(r, 100));
    }
    if (this.state.phase === 'done' && !this.directing) await this.#fromResult();
    const { account, ...spec } = await m.attachStart();
    return { ...spec, label: m.tool.label, account: account?.name ?? null };
  }

  attachEnd(name) {
    const m = this.members.get(name);
    if (!m) return false;
    m.attachEnd();
    if (this.state.phase === 'done') {
      // nothing to carry on with: what you two changed goes into the result
      const p = this.#bringIn(name).catch((e) => this.#warn(e.message)).finally(() => (this.jobs.delete(p), this.#saveSoon()));
      this.jobs.add(p);
      return true;
    }
    this.userMessage('(The user talked to you directly in your CLI via /attach. Take that conversation into account and carry on.)', name);
    return true;
  }

  // /role add and remove: members get the new definitions from their next turn
  // /trust yes|remove while running: members pick up the change from their next turn
  refreshTrust() {
    this.trust = trustState(this.root, { home: this.accounts.home });
    for (const m of this.members.values()) m.untrusted = this.trust.untrustedTools.includes(m.tool.id);
    return { trusted: this.trust.trusted };
  }

  reloadRoles() {
    this.roles = loadRoles({ root: this.root, home: this.accounts.home });
    return [...this.roles.keys()];
  }

  resumeMember(name) {
    this.pausedMembers.delete(name);
    this.#pump();
  }

  // ---- persistence -------------------------------------------------------------------------------
  #toState() {
    const injectors = this.injectorsDirty ? [...new Set(Object.values(this.ws.injectors))].map((i) => i.snapshot()) : [];
    const { mode, root, top, rel, base, start, on, sessionId, dirs, branches } = this.ws;
    return {
      version: 1,
      id: this.id,
      task: this.task,
      root: this.root,
      language: this.language,
      team: this.team,
      phase: this.state.phase,
      lead: this.state.lead,
      error: this.state.error,
      board: this.board.snapshot(),
      members: Object.fromEntries([...this.members].map(([n, m]) => [n, { sessionId: m.sessionId, account: m.account?.name ?? null, usage: m.usage, byAccount: m.byAccount, turns: m.turns }])),
      failed: [...this.failed],
      kickoffs: this.kickoffs,
      userNotes: this.userNotes,
      extraAgents: this.extraAgents,
      taskAttempts: [...this.taskAttempts],
      checks: [...this.checks],
      feedback: [...this.feedback],
      openMerges: [...this.openMerges],
      compare: this.compare,
      winner: this.winner,
      round: this.round,
      earlier: this.earlier,
      report: this.report,
      hasResult: this.hasResult,
      prUrl: this.prUrl,
      merged: this.merged,
      pid: this.open ? process.pid : null,
      ws: { mode, root, top, rel, base, start, on, sessionId, dirs, branches },
      injectors,
      savedAt: Date.now(),
    };
  }

  #saveNow() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (!this.ws || !this.team) return;
    try {
      saveState(this.root, this.id, this.#toState());
    } catch (e) {
      if (!this.saveWarned) this.#warn(`Could not save the session state: ${e.message}`);
      this.saveWarned = true;
    }
  }

  #saveSoon() {
    if (this.saveTimer || !this.ws) return;
    this.saveTimer = setTimeout(() => this.#saveNow(), 100);
  }

  async #restoreInjected() {
    if (!this.ws) return;
    for (const inj of new Set(Object.values(this.ws.injectors))) await inj.restoreAll();
    this.injectorsDirty = false;
  }

  static async resume({ root, sessionId, ...opts }) {
    const st = loadState(root, sessionId);
    const eng = new TeamEngine({ ...opts, id: st.id, task: st.task, team: st.team, root, language: opts.language ?? st.language });
    try {
      if (st.cleaned) throw new Error(`Session ${st.id} was cleaned up (gathercode clean): its work folders are gone, so it cannot go on. Its report is in ${sessionDirFor(root, st.id)}.`);
      await eng.#setup(st);
      eng.kickoffs = st.kickoffs ?? {};
      eng.userNotes = st.userNotes ?? [];
      eng.extraAgents = st.extraAgents ?? {};
      eng.taskAttempts = new Map(st.taskAttempts ?? []);
      eng.checks = new Map(st.checks ?? []);
      eng.feedback = new Map(st.feedback ?? []);
      eng.openMerges = new Map(st.openMerges ?? []);
      eng.compare = st.compare ?? false;
      eng.winner = st.winner ?? null;
      eng.round = st.round ?? 1;
      eng.earlier = st.earlier ?? null;
      eng.report = st.report ?? '';
      eng.hasResult = st.hasResult ?? st.phase === 'done';
      eng.prUrl = st.prUrl ?? null;
      eng.merged = st.merged ?? null;
      eng.#emit({ type: 'session_resumed', id: st.id, from: st.phase });
      const lead = st.lead && eng.#usable(st.lead) ? st.lead : eng.nextLead(null);
      if (!lead) throw new Error('No team member can continue.');
      eng.#setLead(lead, null, lead === st.lead ? 'resumed' : 'exhausted');
      if (eng.hasResult) eng.#phase('done');
      else if (!eng.board.planFinal) {
        // stopped before a plan was agreed: plan again from the kickoff
        (async () => {
          try {
            if (eng.compare) {
              await eng.#chooseLead({ quick: true });
              eng.#comparePlan();
            } else {
              await eng.#chooseLead();
              await eng.#negotiate();
            }
            await eng.#afterPlan();
          } catch (e) {
            if (!eng.stopped) eng.#fail(e);
          }
        })();
      } else if (st.phase === 'awaiting_approval') await eng.#afterPlan();
      else eng.run();
    } catch (e) {
      eng.#fail(e);
    }
    return eng;
  }

  async close() {
    if (!REST.has(this.state.phase)) this.stop();
    for (const id of [...this.pendingPerms.keys()]) this.decidePermission(id, 'deny');
    await Promise.allSettled([...this.jobs]);
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    await this.#restoreInjected();
    for (const m of this.members.values()) m.release();
    this.open = false;
    this.#saveNow();
    await this.server?.close();
    this.server = null;
  }
}
