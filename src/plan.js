// Plan = { stages: [{id, name, goal}], tasks: [{id, title, description, stage, owner, depends_on, review_by, status, summary}] }

const str = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v));

export function normalizeStages(rawStages) {
  const used = new Set();
  return (Array.isArray(rawStages) ? rawStages : [])
    .filter((s) => s && (typeof s === 'object' || typeof s === 'string'))
    .map((s, i) => {
      const o = typeof s === 'string' ? { name: s } : s;
      let id = str(o.id) || `s${i + 1}`;
      while (used.has(id)) id = `${id}_`;
      used.add(id);
      return { id, name: str(o.name) || id, goal: str(o.goal) };
    });
}

export function resolveStage(stages, ref) {
  const r = str(ref);
  if (!r) return '';
  return stages.find((s) => s.id === r)?.id ?? stages.find((s) => s.name === r)?.id ?? '';
}

export function resolveMember(members, name) {
  const n = str(name);
  return members.find((m) => m === n) ?? members.find((m) => m.toLowerCase() === n.toLowerCase()) ?? null;
}

// Drop dependencies that point back into the DFS stack. Returns the warnings.
export function breakCycles(tasks) {
  const warnings = [];
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const state = new Map();
  const visit = (t) => {
    state.set(t.id, 1);
    for (const d of [...t.depends_on]) {
      const s = state.get(d);
      if (s === 1) {
        t.depends_on = t.depends_on.filter((x) => x !== d);
        warnings.push(`Removed a dependency cycle: ${t.id} → ${d}`);
      } else if (!s && byId.has(d)) visit(byId.get(d));
    }
    state.set(t.id, 2);
  };
  for (const t of tasks) if (!state.get(t.id)) visit(t);
  return warnings;
}

export function hasCycle(tasks) {
  const copy = tasks.map((t) => ({ id: t.id, depends_on: [...t.depends_on] }));
  return breakCycles(copy).length > 0;
}

export function normalizePlan(raw, members) {
  if (!raw || typeof raw !== 'object') return null;
  const src = Array.isArray(raw.tasks) ? raw : raw.plan && typeof raw.plan === 'object' ? raw.plan : null;
  if (!src || !Array.isArray(src.tasks) || src.tasks.length === 0) return null;
  const warnings = [];
  const stages = normalizeStages(src.stages ?? raw.stages);
  const load = Object.fromEntries(members.map((m) => [m, 0]));
  const used = new Set();
  const tasks = src.tasks
    .filter((t) => t && typeof t === 'object')
    .map((t, i) => {
      let id = str(t.id) || `t${i + 1}`;
      if (used.has(id)) id = `${id}_${i + 1}`;
      used.add(id);
      let owner = resolveMember(members, t.owner);
      if (!owner) {
        owner = members.reduce((best, m) => (load[m] < load[best] ? m : best), members[0]);
        warnings.push(`Task ${id}: owner '${str(t.owner) || 'none'}' is not on the team; assigned to ${owner}.`);
      }
      load[owner]++;
      const reviewer = resolveMember(members, t.review_by);
      const deps = Array.isArray(t.depends_on) ? t.depends_on : t.depends_on ? [t.depends_on] : [];
      return {
        id,
        title: str(t.title) || `Task ${i + 1}`,
        description: str(t.description),
        stage: resolveStage(stages, t.stage),
        owner,
        depends_on: deps.map(str).filter(Boolean),
        review_by: reviewer && reviewer !== owner ? reviewer : null,
        deliverable: str(t.deliverable),
        status: 'pending',
        summary: '',
      };
    });
  if (!tasks.length) return null;
  const ids = new Set(tasks.map((t) => t.id));
  for (const t of tasks) t.depends_on = [...new Set(t.depends_on)].filter((d) => d !== t.id && ids.has(d));
  warnings.push(...breakCycles(tasks));
  return { stages, tasks, warnings };
}

export function planToText({ stages = [], tasks = [] } = {}) {
  if (!tasks.length) return '(no plan yet)';
  const line = (t) => {
    const deps = t.depends_on.length ? ` ← ${t.depends_on.join(', ')}` : '';
    const rev = t.review_by ? ` (review: ${t.review_by})` : '';
    let s = `- [${t.id}] (${t.owner}, ${t.status}) ${t.title}${deps}${rev}`;
    if (t.description) s += `\n    ${t.description}`;
    if (t.summary) s += `\n    result: ${t.summary.slice(0, 300)}`;
    return s;
  };
  const groups = [...stages.map((s) => ({ name: s.name, items: tasks.filter((t) => t.stage === s.id) })), { name: 'Other', items: tasks.filter((t) => !stages.some((s) => s.id === t.stage)) }];
  return groups
    .filter((g) => g.items.length)
    .map((g) => `[${g.name}]\n${g.items.map(line).join('\n')}`)
    .join('\n');
}
