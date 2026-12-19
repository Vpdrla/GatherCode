// Tools every team member gets through the shared "gathercode" MCP server.
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const S = { type: 'string' };

const TASK = {
  type: 'object',
  properties: { id: S, title: S, description: S, stage: S, owner: S, depends_on: { type: 'array', items: S }, review_by: S, deliverable: S, status: { type: 'string', enum: ['pending'] } },
};

export const TOOLS = [
  {
    name: 'board_view',
    description: 'Show the shared GatherCode team board: lead, members, stages, every task (owner, status, dependencies, result summaries) and pending proposals.',
    inputSchema: obj({}),
  },
  {
    name: 'task_update',
    description: 'Update one of YOUR tasks. Call with in_progress when you start and done (with a short summary: what you produced and where) when you finish. Use blocked/failed with the reason. When the team has a gate command or a reviewer for the task, done puts it in review first: it counts as done once the checks pass.',
    inputSchema: obj({ task_id: S, status: { type: 'string', enum: ['in_progress', 'done', 'blocked', 'failed'] }, summary: S }, ['task_id', 'status']),
  },
  {
    name: 'send_message',
    description: 'Send a message to a teammate (their name), the lead ("lead"), everyone ("all") or the human ("user"). Use it to agree on interfaces, hand over information or ask teammates.',
    inputSchema: obj({ to: S, text: S }, ['to', 'text']),
  },
  {
    name: 'read_messages',
    description: 'Read (and mark as read) messages sent to you by teammates or the user.',
    inputSchema: obj({}),
  },
  {
    name: 'propose_change',
    description: 'Propose a plan change to the lead: add/split a task, change an owner, add a stage, or anything else. The lead decides. Put a structured suggestion in payload when you can (e.g. {"title","owner","depends_on"}).',
    inputSchema: obj({ kind: { type: 'string', enum: ['add_task', 'split_task', 'reassign', 'add_stage', 'other'] }, description: S, payload: { type: 'object' } }, ['kind', 'description']),
  },
  {
    name: 'decide_change',
    description: 'LEAD ONLY. Accept or reject a pending proposal. Accepting does not edit the plan by itself: call edit_plan to apply it.',
    inputSchema: obj({ proposal_id: S, decision: { type: 'string', enum: ['accept', 'reject'] }, note: S }, ['proposal_id', 'decision']),
  },
  {
    name: 'edit_plan',
    description: 'LEAD ONLY. Edit the shared plan atomically: add_stages [{name, goal}], add_tasks [task], update_tasks [{id, ...fields}], remove_task_ids [id]. In-progress tasks cannot be removed. The team is notified.',
    inputSchema: obj({
      add_stages: { type: 'array', items: { type: 'object', properties: { id: S, name: S, goal: S } } },
      add_tasks: { type: 'array', items: TASK },
      update_tasks: { type: 'array', items: TASK },
      remove_task_ids: { type: 'array', items: S },
    }),
  },
  {
    name: 'request_review',
    description: "Ask a teammate to review one of the tasks (usually yours). They get a message with the task id.",
    inputSchema: obj({ to: S, task_id: S, note: S }, ['to', 'task_id']),
  },
  {
    name: 'review_verdict',
    description: 'Give your verdict on a task you were asked to review (status "review"). approve: it does what the task asks and nothing is broken. changes: concrete problems the owner must fix, in notes (file:line and what to change).',
    inputSchema: obj({ task_id: S, verdict: { type: 'string', enum: ['approve', 'changes'] }, notes: S }, ['task_id', 'verdict']),
  },
  {
    name: 'record_decision',
    description: 'Record a decision the team settled that later work in this project should follow (e.g. "Use SQLite for storage", "API errors are JSON {error}"). It is kept in .gathercode/decisions.md, read by every later session, and told to your teammates now. One decision per call, in one sentence.',
    inputSchema: obj({ text: S }, ['text']),
  },
  {
    name: 'wait_for_task',
    description: 'Block until a task is done or failed, up to timeout_s seconds (max 55). Call again if it is still pending.',
    inputSchema: obj({ task_id: S, timeout_s: { type: 'number' } }, ['task_id']),
  },
  {
    name: 'member_changes',
    description: "Show what a teammate has changed so far in their workspace (diff against the starting commit).",
    inputSchema: obj({ member: S }, ['member']),
  },
  {
    name: 'read_member_file',
    description: "Read a file from a teammate's workspace (path relative to their workspace root).",
    inputSchema: obj({ member: S, path: S }, ['member', 'path']),
  },
  {
    name: 'define_agent',
    description: 'Create a specialist subagent for yourself (for: "self") or for a teammate (for: their name). It becomes available from that member\'s next turn.',
    inputSchema: obj({ for: S, name: { type: 'string', description: 'lowercase-with-dashes' }, description: { type: 'string', description: 'When to use this agent.' }, prompt: { type: 'string', description: 'The system prompt of the new agent.' } }, ['for', 'name', 'description', 'prompt']),
  },
  {
    name: 'report_progress',
    description: 'Show a one-line progress update to the human watching the GatherCode screen.',
    inputSchema: obj({ text: S }, ['text']),
  },
  {
    name: 'ask_user',
    description: 'Ask the human a question that only they can answer. Waits up to 5 minutes for the answer; if none arrives, the answer will come later as a message — keep working on what you can meanwhile.',
    inputSchema: obj({ question: S }, ['question']),
  },
  {
    name: 'permission_prompt',
    description: 'Internal: GatherCode asks the human whether a tool call may run. Do not call this yourself.',
    inputSchema: obj({ tool_name: S, input: { type: 'object' }, tool_use_id: S }, ['tool_name']),
  },
];
