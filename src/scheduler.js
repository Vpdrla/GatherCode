const SETTLED = new Set(['done', 'failed']);

export function readyTasks(board, owner) {
  return board.tasks.filter(
    (t) => t.owner === owner && t.status === 'pending' && t.depends_on.every((d) => board.getTask(d)?.status === 'done'),
  );
}

export function allSettled(board) {
  return board.tasks.every((t) => SETTLED.has(t.status));
}

export function isDeadlocked(board, running, owners = board.members) {
  if (running.size > 0) return false;
  if (allSettled(board)) return false;
  return owners.every((o) => readyTasks(board, o).length === 0);
}
