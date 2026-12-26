// Shared team state seen through the bridge: plan (stages/tasks), proposals, messages, questions.
import { normalizeStages, resolveStage, resolveMember, hasCycle } from './plan.js';

// review: the owner says it is done; GatherCode's checks (gate, reviewer) are still due
const STATUSES = new Set(['pending', 'in_progress', 'review', 'done', 'failed', 'blocked']);
const str = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v));

export class Board {
  constructor({ members = [] } = {}) {
    this.members = [...members];
    this.lead = null;
    this.stages = [];
    this.tasks = [];
    this.planVersion = 0;
    this.planFinal = false;
    this.proposals = [];
    this.messages = [];
    this.questions = [];
    this.reviews = [];
    this.agents = [];
    this.seq = { m: 0, p: 0, q: 0, r: 0 };
    this.listeners = new Set();
  }

  on(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  #emit(e) {
    for (const fn of this.listeners) fn(e);
  }

  setLead(name) {
    this.lead = name;
    this.#emit({ kind: 'lead', lead: name });
  }

  setPlan(plan, { by = 'system', final = false } = {}) {
    const prev = new Map(this.tasks.map((t) => [t.id, t]));
    this.stages = (plan?.stages ?? []).map((s) => ({ ...s }));
    this.tasks = (plan?.tasks ?? []).map((t) => ({ ...t, depends_on: [...t.depends_on], status: prev.get(t.id)?.status ?? t.status ?? 'pending', summary: prev.get(t.id)?.summary ?? t.summary ?? '' }));
    this.planVersion++;
    this.planFinal = final;
    this.#emit({ kind: 'plan', by, final });
  }

  // The next request: an empty plan, nothing left to decide, and no old mail to wake anybody.
  startOver() {
    this.stages = [];
    this.tasks = [];
    this.planFinal = false;
    this.proposals = this.proposals.filter((p) => p.status !== 'pending');
    for (const m of this.messages) for (const n of this.members) m.readBy.add(n);
  }

  getTask(id) {
    return this.tasks.find((t) => t.id === id) ?? null;
  }

  editPlan(by, ops = {}) {
    const stages = this.stages.map((s) => ({ ...s }));
    const tasks = this.tasks.map((t) => ({ ...t, depends_on: [...t.depends_on] }));
    const added = [];
    const fail = (error) => ({ ok: false, error });
    for (const s of normalizeStages(ops.add_stages ?? [])) {
      const id = stages.some((x) => x.id === s.id) ? `s${stages.length + 1}` : s.id;
      stages.push({ ...s, id });
    }
    for (const id of ops.remove_task_ids ?? []) {
      const t = tasks.find((x) => x.id === id);
      if (!t) return fail(`No such task: ${id}`);
      if (t.status === 'in_progress') return fail(`Cannot remove a task that is in_progress: ${id}`);
      tasks.splice(tasks.indexOf(t), 1);
      for (const o of tasks) o.depends_on = o.depends_on.filter((d) => d !== id);
    }
    let n = tasks.reduce((mx, t) => Math.max(mx, Number(/^t(\d+)$/.exec(t.id)?.[1] ?? 0)), 0);
    for (const raw of ops.add_tasks ?? []) {
      const owner = resolveMember(this.members, raw.owner);
      if (!owner) return fail(`Owner is not on the team: ${raw.owner}`);
      let id = str(raw.id);
      if (!id || tasks.some((t) => t.id === id)) id = `t${++n}`;
      const reviewer = resolveMember(this.members, raw.review_by);
      tasks.push({ id, title: str(raw.title) || id, description: str(raw.description), stage: resolveStage(stages, raw.stage), owner, depends_on: (raw.depends_on ?? []).map(str), review_by: reviewer && reviewer !== owner ? reviewer : null, deliverable: str(raw.deliverable), status: 'pending', summary: '' });
      added.push(id);
    }
    for (const u of ops.update_tasks ?? []) {
      const t = tasks.find((x) => x.id === u.id);
      if (!t) return fail(`No such task: ${u.id}`);
      if (u.owner !== undefined) {
        const owner = resolveMember(this.members, u.owner);
        if (!owner) return fail(`Owner is not on the team: ${u.owner}`);
        t.owner = owner;
      }
      for (const k of ['title', 'description', 'deliverable']) if (u[k] !== undefined) t[k] = str(u[k]);
      if (u.stage !== undefined) t.stage = resolveStage(stages, u.stage);
      if (u.depends_on !== undefined) t.depends_on = (u.depends_on ?? []).map(str);
      if (u.review_by !== undefined) {
        const r = resolveMember(this.members, u.review_by);
        t.review_by = r && r !== t.owner ? r : null;
      }
      if (u.status === 'pending' && ['failed', 'blocked'].includes(t.status)) t.status = 'pending'; // allow retry
    }
    const ids = new Set(tasks.map((t) => t.id));
    for (const t of tasks) {
      const bad = t.depends_on.filter((d) => !ids.has(d) || d === t.id);
      if (bad.length) return fail(`Task ${t.id} depends on missing tasks: ${bad.join(', ')}`);
    }
    if (hasCycle(tasks)) return fail('Not applied: it would create a dependency cycle.');
    this.stages = stages;
    this.tasks = tasks;
    this.planVersion++;
    this.#emit({ kind: 'plan', by, final: this.planFinal, edit: true });
    return { ok: true, added };
  }

  // GatherCode picks or replaces a task's reviewer.
  setReviewer(id, name) {
    const t = this.getTask(id);
    if (!t || t.review_by === name || t.owner === name) return false;
    t.review_by = name;
    this.#emit({ kind: 'task', task: { ...t } });
    return true;
  }

  updateTask(who, id, { status, summary } = {}) {
    const t = this.getTask(id);
    if (!t) return { ok: false, error: `unknown task ${id}` };
    if (who !== 'system' && who !== t.owner) return { ok: false, error: `task ${id} owner is ${t.owner} (only the owner can update it)` };
    if (status !== undefined && !STATUSES.has(status)) return { ok: false, error: `invalid status ${status}` };
    if (status !== undefined) t.status = status;
    if (summary !== undefined) t.summary = String(summary);
    this.#emit({ kind: 'task', task: { ...t } });
    return { ok: true, task: t };
  }

  addMessage({ from, to, text }) {
    const m = { id: ++this.seq.m, from, to, text: String(text ?? ''), ts: Date.now(), readBy: new Set() };
    this.messages.push(m);
    this.#emit({ kind: 'message', message: { ...m, readBy: undefined } });
    return m;
  }

  #isFor(m, member) {
    if (m.from === member) return false;
    return m.to === member || (m.to === 'all' && member !== 'user') || (m.to === 'lead' && member === this.lead);
  }

  unread(member, { consume = false } = {}) {
    const list = this.messages.filter((m) => this.#isFor(m, member) && !m.readBy.has(member));
    if (consume) for (const m of list) m.readBy.add(member);
    return list.map(({ readBy, ...m }) => m);
  }

  markRead(member, messageId) {
    const m = this.messages.find((x) => x.id === messageId);
    if (m) m.readBy.add(member);
  }

  propose({ by, kind = 'other', description = '', payload = null }) {
    const p = { id: `p${++this.seq.p}`, by, kind, description: str(description), payload, status: 'pending', ts: Date.now() };
    this.proposals.push(p);
    this.#emit({ kind: 'proposal', proposal: { ...p } });
    return p;
  }

  pendingProposals() {
    return this.proposals.filter((p) => p.status === 'pending');
  }

  decide(id, { by, accept, note = '' }) {
    const p = this.proposals.find((x) => x.id === id);
    if (!p) return { ok: false, error: `No such proposal: ${id}` };
    if (p.status !== 'pending') return { ok: false, error: `Proposal already decided: ${id}` };
    p.status = accept ? 'accepted' : 'rejected';
    p.decidedBy = by;
    p.note = str(note);
    this.addMessage({ from: by, to: p.by, text: `[Proposal ${id} ${accept ? 'accepted' : 'rejected'}] ${p.note}`.trim() });
    this.#emit({ kind: 'proposal', proposal: { ...p } });
    return { ok: true, proposal: p };
  }

  ask({ from, text }) {
    const q = { id: `q${++this.seq.q}`, from, text: str(text), status: 'open', answer: null, ts: Date.now() };
    this.questions.push(q);
    this.#emit({ kind: 'question', question: { ...q } });
    return q;
  }

  answer(id, text) {
    const q = this.questions.find((x) => x.id === id);
    if (!q || q.status !== 'open') return { ok: false };
    q.status = 'answered';
    q.answer = str(text);
    this.addMessage({ from: 'user', to: q.from, text: `[Answer to question ${id}] ${q.answer}` });
    this.#emit({ kind: 'question', question: { ...q } });
    return { ok: true, question: q };
  }

  openQuestions() {
    return this.questions.filter((q) => q.status === 'open');
  }

  requestReview({ from, to, task_id, note = '' }) {
    const r = { id: `r${++this.seq.r}`, from, to, task_id, note: str(note), ts: Date.now() };
    this.reviews.push(r);
    this.addMessage({ from, to, text: `[Review request ${task_id}] ${r.note}`.trim() });
    return r;
  }

  defineAgent(def) {
    const entry = { ...def, ts: Date.now() };
    this.agents = this.agents.filter((a) => !(a.name === def.name && a.for === def.for));
    this.agents.push(entry);
    this.#emit({ kind: 'agent', agent: entry });
    return entry;
  }

  snapshot() {
    return {
      lead: this.lead,
      members: [...this.members],
      stages: this.stages.map((s) => ({ ...s })),
      tasks: this.tasks.map((t) => ({ ...t, depends_on: [...t.depends_on] })),
      planVersion: this.planVersion,
      planFinal: this.planFinal,
      proposals: this.proposals.map((p) => ({ ...p })),
      messages: this.messages.map(({ readBy, ...m }) => ({ ...m, readBy: [...readBy] })),
      questions: this.questions.map((q) => ({ ...q })),
      agents: this.agents.map((a) => ({ ...a })),
    };
  }

  static restore(snap) {
    const b = new Board({ members: snap.members ?? [] });
    b.lead = snap.lead ?? null;
    b.stages = snap.stages ?? [];
    b.tasks = snap.tasks ?? [];
    b.planVersion = snap.planVersion ?? 0;
    b.planFinal = !!snap.planFinal;
    b.proposals = snap.proposals ?? [];
    b.messages = (snap.messages ?? []).map((m) => ({ ...m, readBy: new Set(m.readBy ?? []) }));
    b.questions = snap.questions ?? [];
    b.agents = snap.agents ?? [];
    const max = (arr, re) => arr.reduce((mx, x) => Math.max(mx, Number(re.exec(String(x.id))?.[1] ?? 0)), 0);
    b.seq = { m: max(b.messages, /(\d+)/), p: max(b.proposals, /p(\d+)/), q: max(b.questions, /q(\d+)/), r: 0 };
    return b;
  }
}
