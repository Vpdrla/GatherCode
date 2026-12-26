#!/usr/bin/env node
// Stand-in for claude / agy / codex / opencode used by demo mode and tests. Speaks each tool's
// headless JSON format, follows GatherCode's phase markers and calls the bridge over HTTP.
//   node fake-cli.js --vendor claude|agy|codex|opencode|gemini|qwen|copilot|amp [...real flags]
// Env: FAKE_DELAY ms per event · FAKE_FAIL / FAKE_HANG = "member:phase,..." · FAKE_LIMIT_ACCOUNT = "name,..."
//      FAKE_LIMIT_PHASE = phase (default: any) · FAKE_OBJECT = "member,..." (object in plan review round 1)
//      FAKE_PROPOSE = "member,..." · FAKE_CHATTY = "member,..." · FAKE_VOTE = "voter=candidate,*=candidate"
//      FAKE_LIMIT_TEXT = limit message · FAKE_LIMIT_ONCE = 1 (each account hits the limit only once)
//      FAKE_HANG_TEXT = what a hanging member says before it hangs
//      FAKE_BLOCK = "member,..." (marks its work tasks blocked instead of done)
//      FAKE_LS_SKILLS = 1 (first says which skills it finds in its tool's skill folder)
//      FAKE_GATE_FIX = 1 (when its work prompt carries the gate's output "missing gate-ok.txt", writes gate-ok.txt)
//      FAKE_CHANGES = "member,..." (as reviewer, asks for changes the first time it sees a task)
//      FAKE_NO_VERDICT = "member,..." (as reviewer, never gives a verdict)
//      FAKE_SHARED = 1 (every member also writes shared.md, so merges conflict) · FAKE_NO_FINAL_TASK = 1 (plan
//      without the lead's integration task) · FAKE_KEEP_MARKERS = "member,..." (leaves merge conflicts unresolved)
//      FAKE_RESOLVE = 1 (resolves the integration conflicts it is given, keeping its own side)
//      FAKE_ASK = "member,..." (asks the user a question in its work turn) · FAKE_PERM = "member,..." (asks
//      permission to use Bash in its work turn)
//      FAKE_DECIDE = "member,..." (records a decision in its work turn)
//      FAKE_WINNER = member (compare mode: the solution the lead keeps; default the second member)
//      FAKE_LS_SETUP = 1 (claude: first says which personal setup its account folder has and which plugins are on)
//      FAKE_SIZE = small|medium|large|none (the size the lead gives its plan; default medium)
//      FAKE_NO_AUTO_MODE = 1 (claude: refuses --permission-mode auto, as an account without it would)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const argv = process.argv.slice(2);
const V = ['claude', 'agy', 'codex', 'opencode', 'gemini', 'qwen', 'copilot', 'amp'].includes(argv[argv.indexOf('--vendor') + 1]) ? argv[argv.indexOf('--vendor') + 1] : 'claude';
// Qwen Code and Amp write Claude Code's stream
const F = ['qwen', 'amp'].includes(V) ? 'claude' : V;
const flag = (f) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : null);

const HELP = {
  claude: '-p --input-format --output-format --verbose --resume --model --effort --mcp-config --agents --settings --forward-subagent-text --append-system-prompt-file --permission-mode <mode>  Permission mode\n    (choices: "acceptEdits", "auto", "manual") --allowedTools --permission-prompts --permission-prompt-tool --dangerously-skip-permissions',
  agy: '-p --input-format --output-format --conversation --model --effort --print-timeout --dangerously-skip-permissions --agent --settings',
  codex: 'exec --json --skip-git-repo-check --model --config --profile --trust --sandbox --approve-for-me --dangerously-bypass-approvals-and-sandbox',
  opencode: 'run --format --model --variant --session --auto --agent',
  gemini: '--output-format --prompt --model --resume --approval-mode',
  qwen: '--output-format --mcp-config --model --resume --approval-mode --allowed-mcp-server-names',
  copilot: '--output-format --additional-mcp-config --model --reasoning-effort --resume --trust-folder --allow-all --allow-all-tools --no-ask-user',
  amp: '--execute --stream-json --mcp-config --model --effort',
};
if (argv.includes('--help')) {
  console.log(`fake ${V}\n${HELP[V]}`);
  process.exit(0);
}
if (argv.includes('--version')) {
  console.log(`fake-${V} 2.0.0`);
  process.exit(0);
}

// like the real agy: in stream-json input mode a prompt on the command line is refused
if (V === 'agy' && flag('--input-format') === 'stream-json' && (argv.includes('-p') || argv.includes('--print') || argv.includes('--prompt'))) {
  console.error('Error: --input-format stream-json reads prompts from stdin, so a prompt given on the command line is not allowed');
  process.exit(2);
}

// like the real codex (0.177): these two cannot be combined
if (V === 'codex' && (argv.includes('-s') || argv.includes('--sandbox')) && argv.includes('--approve-for-me')) {
  console.error("error: the argument '--sandbox <SANDBOX_MODE>' cannot be used with '--approve-for-me'");
  process.exit(2);
}

const DELAY = Number(process.env.FAKE_DELAY || 0);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const list = (name) => (process.env[name] || '').split(',').map((s) => s.trim()).filter(Boolean);
const emit = async (o) => {
  process.stdout.write(JSON.stringify(o) + '\n');
  if (DELAY) await sleep(DELAY);
};
const fence = (o) => '```json\n' + JSON.stringify(o, null, 2) + '\n```';
// agy (1.6) puts each event's fields under its name: {"event":"result","result":{…}}
const agyEmit = (event, fields, top = {}) => emit({ event, ...top, [event]: fields });
// like the real agy: in a headless run an MCP call that no rule allows is refused
const agyDenied = [];
function agyRefuses(server) {
  if (V !== 'agy' || argv.includes('--dangerously-skip-permissions')) return false;
  let allow = [];
  try {
    allow = JSON.parse(flag('--settings') ?? '{}').permissions?.allow ?? [];
  } catch {
    /* not JSON: nothing allowed */
  }
  return !allow.some((r) => r === 'mcp(*)' || r === `mcp(${server}/*)`);
}
// like the real codex: `codex exec` cancels an MCP call that is not approved in its config
function codexRefuses(server) {
  if (V !== 'codex' || argv.includes('--dangerously-bypass-approvals-and-sandbox')) return false;
  let toml = '';
  try {
    toml = fs.readFileSync(path.join(process.env.CODEX_HOME ?? '', `${flag('-p')}.config.toml`), 'utf8');
  } catch {
    return true; // no profile: the server is not even configured
  }
  const at = toml.indexOf(`[mcp_servers.${server}]`);
  return at < 0 || !/default_tools_approval_mode = "approve"/.test(toml.slice(at).split(/\n\[/)[0]);
}

function resumeId() {
  if (V === 'claude') return flag('--resume');
  if (V === 'agy') return flag('--conversation');
  if (V === 'codex') return argv.includes('resume') ? argv[argv.indexOf('resume') + 1] : null;
  if (V === 'gemini' || V === 'qwen') return flag('--resume');
  if (V === 'copilot') return argv.find((a) => a.startsWith('--resume='))?.slice(9) ?? null;
  if (V === 'amp') return argv.includes('continue') ? argv[argv.indexOf('continue') + 1] : null;
  return flag('-s');
}
const accountDir = { claude: process.env.CLAUDE_CONFIG_DIR, agy: process.env.HOME, codex: process.env.CODEX_HOME, opencode: process.env.XDG_CONFIG_HOME, gemini: process.env.GEMINI_CLI_HOME, qwen: process.env.QWEN_HOME, copilot: process.env.COPILOT_HOME, amp: process.env.XDG_CONFIG_HOME }[V] || '';
const sid = resumeId() || (V === 'opencode' ? `ses_${crypto.randomBytes(6).toString('hex')}` : V === 'amp' ? `T-${crypto.randomUUID()}` : crypto.randomUUID());
let step = 0;

// ---- vendor emitters -----------------------------------------------------------------------
const E = {
  async init() {
    if (F === 'claude') await emit({ type: 'system', subtype: 'init', session_id: sid, model: `fake-${V}`, tools: ['Bash', 'Agent'] });
    else if (V === 'gemini') await emit({ type: 'init', timestamp: new Date().toISOString(), session_id: sid, model: 'fake-gemini-cli' });
    else if (V === 'copilot') await emit({ type: 'session.start', data: { sessionId: sid, selectedModel: 'fake-copilot' } });
    else if (V === 'agy') await agyEmit('init', { cwd: process.cwd(), tools: ['run_command', 'call_mcp_tool'], permission_mode: 'request-review', model: 'fake-gemini' }, { conversation_id: sid });
    else if (V === 'codex') {
      await emit({ type: 'thread.started', thread_id: sid });
      await emit({ type: 'turn.started' });
    } else await emit({ type: 'step_start', sessionID: sid, part: { type: 'step-start' } });
  },
  async text(t, sub) {
    if (F === 'claude') await emit({ type: 'assistant', ...(sub ? { parent_tool_use_id: sub } : {}), message: { content: [{ type: 'text', text: t }] } });
    else if (V === 'gemini') {
      for (const part of `${t}\n`.match(/[\s\S]{1,60}/g) ?? []) await emit({ type: 'message', role: 'assistant', content: part, delta: true });
    } else if (V === 'copilot') {
      await emit({ type: 'assistant.message_delta', data: { deltaContent: t }, ephemeral: true });
      await emit({ type: 'assistant.message', data: { content: t, toolRequests: [], outputTokens: 40 } });
    }
    else if (V === 'agy') {
      step++;
      for (const part of t.match(/[\s\S]{1,60}/g) ?? []) await agyEmit('step_update', { conversation_id: sid, step_index: step, state: 'ACTIVE', step_type: 'agent_response', text_delta: part });
      await agyEmit('step_update', { conversation_id: sid, step_index: step, state: 'DONE', step_type: 'agent_response', text_delta: '\n', usage: { input_tokens: 700, output_tokens: 190 } });
    } else if (V === 'codex') await emit({ type: 'item.completed', item: { id: `item_${++step}`, type: 'agent_message', text: t } });
    else await emit({ type: 'text', sessionID: sid, part: { type: 'text', text: t } });
  },
  async tool(name, input, output) {
    const id = `t_${crypto.randomBytes(4).toString('hex')}`;
    if (F === 'claude') {
      await emit({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
      await emit({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: output }] } });
    } else if (V === 'gemini') {
      const tool = name.startsWith('mcp__') ? `mcp_${name.split('__')[1]}_${name.split('__')[2]}` : name;
      await emit({ type: 'tool_use', tool_name: tool, tool_id: id, parameters: input });
      await emit({ type: 'tool_result', tool_id: id, status: 'success', output });
    } else if (V === 'copilot') {
      const [, server, mcpTool] = name.startsWith('mcp__') ? name.split('__') : [];
      const d = { toolCallId: id, toolName: server ? `${server}-${mcpTool}` : name, arguments: input, ...(server ? { mcpServerName: server, mcpToolName: mcpTool } : {}) };
      await emit({ type: 'tool.execution_start', data: d });
      await emit({ type: 'tool.execution_complete', data: { toolCallId: id, success: true, result: { content: output } } });
    } else if (V === 'agy') {
      step++;
      // MCP tools go through call_mcp_tool, as with the real agy
      const [, server, mcpTool] = name.startsWith('mcp__') ? name.split('__') : [];
      const info = server ? { name: 'call_mcp_tool', parameters: { Arguments: input, ServerName: server, ToolName: mcpTool } } : { name, parameters: input };
      await agyEmit('step_update', { conversation_id: sid, step_index: step, state: 'ACTIVE', step_type: 'tool', tool_name: info.name, tool_info: info });
      if (server && agyRefuses(server)) {
        agyDenied.push({ action: 'mcp', display_name: 'McpTool' });
        await agyEmit('step_update', { conversation_id: sid, step_index: step, state: 'ERROR', step_type: 'tool', tool_name: info.name, tool_info: { ...info, error: { type: 'TOOL_ERROR', message: `permission check failed for mcp "${server}/${mcpTool}": user denied permission for mcp(${server}/${mcpTool})` } } });
      } else await agyEmit('step_update', { conversation_id: sid, step_index: step, state: 'DONE', step_type: 'tool', tool_name: info.name, tool_info: { ...info, output } });
    } else if (V === 'codex') {
      const item = name.startsWith('mcp__') ? { id, type: 'mcp_tool_call', server: 'gathercode', tool: name.split('__')[2], arguments: input } : { id, type: 'command_execution', command: `${name} ${JSON.stringify(input)}` };
      await emit({ type: 'item.started', item: { ...item, status: 'in_progress' } });
      await emit({ type: 'item.completed', item: { ...item, status: 'completed', aggregated_output: output } });
    } else {
      await emit({ type: 'tool_use', sessionID: sid, part: { type: 'tool', tool: name, callID: id, state: { status: 'completed', input, output } } });
    }
  },
  async subagent(name, role, work) {
    const id = `sub_${crypto.randomBytes(4).toString('hex')}`;
    if (F === 'claude') {
      await emit({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: V === 'claude' ? 'Agent' : 'Task', input: { subagent_type: name, description: role } }] } });
      await work(id);
      await emit({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: `${role} done` }] } });
    } else if (V === 'agy') {
      step++;
      const s = step;
      const info = { subagents: [{ type_name: `gc-${name}`, role, conversation_id: `${sid}-sub-${s}` }] };
      await agyEmit('step_update', { conversation_id: sid, step_index: s, state: 'ACTIVE', step_type: 'tool', tool_name: 'invoke_subagent', subagent_info: info });
      await work(null);
      await agyEmit('step_update', { conversation_id: sid, step_index: s, state: 'DONE', step_type: 'tool', tool_name: 'invoke_subagent', subagent_info: info, tool_info: { name: 'invoke_subagent', output: 'ok' } });
    } else if (V === 'opencode') {
      await emit({ type: 'tool_use', sessionID: sid, part: { type: 'tool', tool: 'task', callID: id, state: { status: 'running', input: { subagent_type: name, description: role } } } });
      await work(null);
      await emit({ type: 'tool_use', sessionID: sid, part: { type: 'tool', tool: 'task', callID: id, state: { status: 'completed', input: { subagent_type: name, description: role }, output: 'ok' } } });
    } else {
      await work(null); // codex has no subagents
    }
  },
  async done(ok, text) {
    if (V === 'claude') await emit({ type: 'result', subtype: ok ? 'success' : 'error_during_execution', is_error: !ok, result: text, session_id: sid, total_cost_usd: ok ? 0.0123 : 0, usage: { input_tokens: 1200, output_tokens: 300 } });
    else if (F === 'claude') await emit({ type: 'result', subtype: ok ? 'success' : 'error_during_execution', is_error: !ok, ...(ok ? { result: text } : { error: V === 'amp' ? text : { message: text } }), session_id: sid, usage: { input_tokens: 1000, output_tokens: 260 } });
    else if (V === 'gemini') {
      if (!ok) await emit({ type: 'error', severity: 'error', message: text });
      await emit({ type: 'result', status: ok ? 'success' : 'error', ...(ok ? {} : { error: { type: 'Error', message: text } }), stats: { input_tokens: 1000, output_tokens: 240 } });
    } else if (V === 'copilot') {
      if (!ok) await emit({ type: 'session.error', data: { errorType: 'query', message: text } });
      await emit({ type: 'result', sessionId: sid, exitCode: ok ? 0 : 1, usage: { premiumRequests: 1 } });
    } else if (V === 'agy') await agyEmit('result', { conversation_id: sid, status: ok ? 'SUCCESS' : 'ERROR', response: ok ? text : '', ...(ok ? {} : { error: text }), num_turns: 1, usage: { input_tokens: 1400, output_tokens: 380, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 1780 }, ...(agyDenied.length ? { denied_actions: agyDenied } : {}) });
    else if (V === 'codex') {
      if (ok) await emit({ type: 'turn.completed', usage: { input_tokens: 1100, cached_input_tokens: 200, output_tokens: 250 } });
      else {
        await emit({ type: 'error', message: text });
        await emit({ type: 'turn.failed', error: { message: text } });
      }
    } else if (ok) await emit({ type: 'step_finish', sessionID: sid, part: { type: 'step-finish', reason: 'stop', tokens: { input: 900, output: 200, cache: { read: 100 } }, cost: 0.002 } });
    else await emit({ type: 'error', sessionID: sid, error: { name: 'APIError', data: { message: text } } });
    if (!ok) process.exitCode = 1;
  },
};

async function readPrompt() {
  let data = '';
  for await (const c of process.stdin) data += c;
  if (V === 'claude' || V === 'agy') {
    const line = data.split(/\r?\n/).find((l) => l.trim());
    try {
      return JSON.parse(line).message?.content ?? '';
    } catch {
      return line ?? '';
    }
  }
  return data;
}

async function bridge(tool, args) {
  if (!process.env.GC_URL) return null;
  if (agyRefuses('gathercode')) {
    agyDenied.push({ action: 'mcp', display_name: 'McpTool' });
    return null; // the real agy refuses the call: it never reaches GatherCode
  }
  if (codexRefuses('gathercode')) return null;
  try {
    const r = await fetch(`${process.env.GC_URL}/bridge/call`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-gc-token': process.env.GC_TOKEN || '' },
      body: JSON.stringify({ member: process.env.GC_MEMBER, tool, args }),
    });
    return await r.json();
  } catch {
    return null;
  }
}

// ---- merge conflicts ---------------------------------------------------------------------------
const MARKERS = /^<{7} .*\r?\n([\s\S]*?)^={7}\r?\n[\s\S]*?^>{7} .*(?:\r?\n|$)/gm;
const hasMarkers = (file) => fs.existsSync(file) && /^<{7} /m.test(fs.readFileSync(file, 'utf8'));
const listed = (prompt, after) => {
  const m = new RegExp(`${after}[^\\n]*\\n((?:- .*(?:\\n|$))+)`).exec(prompt);
  return m ? m[1].split('\n').map((l) => l.replace(/^- /, '').trim()).filter(Boolean) : [];
};
function resolveKeepingOurs(files) {
  for (const f of files) {
    const p = path.join(process.cwd(), f);
    if (hasMarkers(p)) fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(MARKERS, '$1'));
  }
}

// ---- phases --------------------------------------------------------------------------------
function plan(team, lead, tester = null) {
  const tasks = team.map((m, i) => ({ id: `t${i + 1}`, title: `Build ${m}'s part`, description: `Implement the part ${m} owns`, stage: 's2', owner: m, depends_on: [], deliverable: `${m}-t${i + 1}.md` }));
  // a revision that took a teammate's advice: testing becomes its own task, owned by that teammate
  if (tester) tasks.push({ id: `t${tasks.length + 1}`, title: 'Tests for every part', description: 'Write and run the tests', stage: 's2', owner: tester, depends_on: tasks.map((t) => t.id), deliverable: 'tests' });
  if (!process.env.FAKE_NO_FINAL_TASK) tasks.push({ id: `t${tasks.length + 1}`, title: 'Integration review', description: 'Collect every result and review it', stage: 's3', owner: lead, depends_on: tasks.map((t) => t.id), deliverable: 'review' });
  return { stages: [{ id: 's1', name: 'Research' }, { id: 's2', name: 'Build' }, { id: 's3', name: 'Review' }], tasks };
}
// who objected, from a revise prompt's "Objections:" list ("- name: comments")
const objectors = (prompt) => listed(prompt, 'Objections:').map((l) => l.split(':')[0].trim());

async function main() {
  const prompt = await readPrompt();
  const mark = (k) => new RegExp(`\\[\\[GC:${k}(?:=([^\\]]*))?\\]\\]`).exec(prompt);
  const phase = mark('PHASE')?.[1] ?? 'chat';
  const me = mark('MEMBER')?.[1] ?? process.env.GC_MEMBER ?? 'member';
  const team = (mark('TEAM')?.[1] ?? me).split(',').filter(Boolean);
  const lead = mark('LEAD')?.[1] ?? team[0];
  const tasks = (mark('TASKS')?.[1] ?? '').split(',').filter(Boolean);
  const hit = (envName) => list(envName).some((p) => p === me || p === `${me}:${phase}`);

  await E.init();
  if (process.env.FAKE_LS_SKILLS) {
    const d = path.join(process.cwd(), { claude: '.claude/skills', agy: '.agents/skills', codex: '.agents/skills', opencode: '.opencode/skills', gemini: '.gemini/skills', qwen: '.qwen/skills', copilot: '.github/skills', amp: '.agents/skills' }[V]);
    const names = fs.existsSync(d) ? fs.readdirSync(d).filter((n) => fs.existsSync(path.join(d, n, 'SKILL.md'))) : [];
    await E.text(`skills: ${names.join(',')}`);
  }

  if (process.env.FAKE_LS_SETUP && V === 'claude') {
    const have = ['plugins', 'agents', 'commands', 'output-styles', 'CLAUDE.md'].filter((n) => accountDir && fs.existsSync(path.join(accountDir, n)));
    let on = [];
    try {
      on = Object.keys(JSON.parse(fs.readFileSync(flag('--settings'), 'utf8')).enabledPlugins ?? {});
    } catch {
      /* no settings file */
    }
    await E.text(`setup: ${have.join(',')}; plugins on: ${on.join(',')}`);
  }

  if (V === 'claude' && resumeId()) {
    const t = path.join(accountDir, 'projects', 'fake', `${sid}.jsonl`);
    if (!fs.existsSync(t)) {
      await E.done(false, `No conversation found with session ID: ${sid}`);
      return;
    }
  }
  if (V === 'claude' && accountDir) {
    const t = path.join(accountDir, 'projects', 'fake', `${sid}.jsonl`);
    fs.mkdirSync(path.dirname(t), { recursive: true });
    fs.appendFileSync(t, JSON.stringify({ phase, at: Date.now() }) + '\n');
  }

  if (process.env.FAKE_NO_AUTO_MODE && flag('--permission-mode') === 'auto') {
    await E.done(false, process.env.FAKE_NO_AUTO_MODE === 'odd' ? 'Error: unsupported option for this organization' : 'Auto mode is not available for your account.');
    return;
  }
  const limitPhase = process.env.FAKE_LIMIT_PHASE;
  const onceMark = path.join(accountDir || '.', '.fake-limited');
  const limitedAcct = list('FAKE_LIMIT_ACCOUNT').some((n) => accountDir.includes(`${V}-${n}`));
  if (limitedAcct && (!limitPhase || limitPhase === phase) && !(process.env.FAKE_LIMIT_ONCE && fs.existsSync(onceMark))) {
    if (process.env.FAKE_LIMIT_ONCE) fs.writeFileSync(onceMark, String(Date.now()));
    await E.done(false, process.env.FAKE_LIMIT_TEXT || "You've hit your session limit · resets 3pm");
    return;
  }
  if (list('FAKE_HANG').includes(`${me}:${phase}`)) {
    await E.text(process.env.FAKE_HANG_TEXT || 'Thinking…');
    setInterval(() => {}, 1000);
    return;
  }
  if (list('FAKE_FAIL').includes(`${me}:${phase}`)) {
    await E.text('Something went wrong.');
    await E.done(false, 'simulated failure');
    return;
  }

  let final;
  let said = false; // whether `final` was already emitted as the last text
  switch (phase) {
    case 'kickoff': {
      const votes = Object.fromEntries(list('FAKE_VOTE').map((p) => p.split('=')));
      await E.text(`${me}: looking at the task.`);
      await E.tool(V === 'claude' ? 'Glob' : 'list_dir', { pattern: '**/*' }, 'README.md');
      final = fence({ understanding: 'Understood the request.', approach: 'Split it into parts and work in parallel', preferred_roles: ['build'], lead_vote: votes[me] ?? votes['*'] ?? team[0], notes: '' });
      break;
    }
    case 'plan_draft':
    case 'plan_revise':
    case 'approve_revise': {
      await E.text(phase === 'plan_draft' ? 'Drafting the plan.' : 'Revising the plan with the feedback.');
      const by = phase === 'plan_revise' ? objectors(prompt) : [];
      const others = team.filter((m) => m !== lead);
      const rationale =
        phase === 'plan_draft'
          ? `Each of you builds one part${others.length ? ` (${others.join(', ')})` : ''}; I review the integration at the end. Say if a split looks wrong.`
          : by.length
            ? `Took ${by.join(' and ')}'s suggestion: testing is now its own task, owned by ${by[0]}.`
            : 'Changed the plan as asked.';
      final = fence({ plan: plan(team, lead, by[0] ?? null), rationale, ...(process.env.FAKE_SIZE === 'none' ? {} : { size: process.env.FAKE_SIZE || 'medium' }) });
      break;
    }
    case 'plan_review': {
      const round = Number(mark('ROUND')?.[1] ?? 1);
      await E.text('Reviewed the plan.');
      const objecting = list('FAKE_OBJECT').includes(me) && round === 1;
      const comments = objecting
        ? `${lead}, testing is buried inside each build task. Please split it into its own task; I can own it.`
        : round > 1
          ? list('FAKE_OBJECT').includes(me)
            ? `Thanks, ${lead}: that covers what I asked. Agreed.`
            : `Agreed, ${lead}. The separate testing task works for me.`
          : `Fine by me, ${lead}. I'll take my part.`;
      final = fence({ verdict: objecting ? 'object' : 'agree', comments });
      break;
    }
    case 'work': {
      const asked = /asked for changes: (.*)/.exec(prompt);
      if (asked) await E.text(`fixing: ${asked[1]}`);
      if (list('FAKE_DECIDE').includes(me)) await bridge('record_decision', { text: 'Use SQLite for storage.' });
      if (list('FAKE_ASK').includes(me)) await E.text(`answer: ${(await bridge('ask_user', { question: 'Which database should we use?' }))?.text ?? ''}`);
      if (list('FAKE_PERM').includes(me)) await E.text(`permission: ${(await bridge('permission_prompt', { tool_name: 'Bash', input: { command: 'rm -rf build' } }))?.text ?? ''}`);
      const conflicted = listed(prompt, 'MERGE CONFLICT');
      if (conflicted.length && !list('FAKE_KEEP_MARKERS').includes(me)) resolveKeepingOurs(conflicted);
      if (process.env.FAKE_SHARED && !hasMarkers(path.join(process.cwd(), 'shared.md'))) fs.writeFileSync(path.join(process.cwd(), 'shared.md'), `${me}\n`);
      if (process.env.FAKE_GATE_FIX && prompt.includes('Its output ends with:\nGATE: missing gate-ok.txt')) fs.writeFileSync(path.join(process.cwd(), 'gate-ok.txt'), 'fixed\n');
      for (const id of tasks) {
        await E.subagent('implementer', `Handle ${id}`, async (parent) => {
          await E.text(`${id}: working`, parent || undefined);
          fs.appendFileSync(path.join(process.cwd(), `${me}-${id}.md`), `# ${id}\nWritten by ${me}.\n`);
          await E.tool(V === 'claude' ? 'Write' : 'write_file', { path: `${me}-${id}.md` }, 'ok');
        });
        const status = list('FAKE_BLOCK').includes(me) ? 'blocked' : 'done';
        await E.tool('mcp__gathercode__task_update', { task_id: id, status }, 'ok');
        await bridge('task_update', { task_id: id, status, summary: status === 'done' ? `Wrote ${me}-${id}.md` : 'Blocked' });
      }
      if (list('FAKE_PROPOSE').includes(me)) {
        const view = await bridge('board_view', {});
        if (!String(view?.text ?? '').includes('Extra tests')) await bridge('propose_change', { kind: 'add_task', description: 'We need an extra testing task', payload: { title: 'Extra tests', owner: me } });
      }
      const next = team[(team.indexOf(me) + 1) % team.length];
      if (next && next !== me) await bridge('send_message', { to: next, text: `${tasks.join(', ')} finished.` });
      final = `Completed ${tasks.join(', ')}.`;
      await E.text(final);
      said = true;
      break;
    }
    case 'review': {
      for (const id of tasks) {
        if (list('FAKE_NO_VERDICT').includes(me)) continue;
        const again = prompt.includes('Earlier review notes');
        if (list('FAKE_CHANGES').includes(me) && !again) await bridge('review_verdict', { task_id: id, verdict: 'changes', notes: 'Please handle empty input' });
        else await bridge('review_verdict', { task_id: id, verdict: 'approve', notes: 'Looks right.' });
      }
      final = `Reviewed ${tasks.join(', ')}.`;
      await E.text(final);
      said = true;
      break;
    }
    case 'messages': {
      const msgs = await bridge('read_messages', {});
      if (list('FAKE_CHATTY').includes(me)) {
        const senders = new Set([...String(msgs?.text ?? '').matchAll(/\[from ([^\] ]+)/g)].map((m) => m[1]));
        for (const from of senders) if (from !== 'user' && from !== 'gathercode' && from !== me) await bridge('send_message', { to: from, text: 'Got it, but one more thing…' });
      }
      final = 'Read the messages.';
      await E.text(final);
      said = true;
      break;
    }
    case 'lead': {
      const props = (mark('PROPOSALS')?.[1] ?? '').split(',').filter(Boolean);
      for (const p of props) {
        await bridge('decide_change', { proposal_id: p, decision: 'accept', note: 'Sounds good' });
        await bridge('edit_plan', { add_tasks: [{ title: `Extra tests (${p})`, owner: lead, stage: 's3', depends_on: [] }] });
      }
      const orphans = (mark('ORPHANS')?.[1] ?? '').split(',').filter(Boolean);
      if (orphans.length) await bridge('edit_plan', { update_tasks: orphans.map((id) => ({ id, owner: me })) });
      final = mark('FINISH_CHECK') ? fence({ decision: 'finish', reason: 'All tasks are done.' }) : 'Checked the progress.';
      await E.text(props.length ? `Applied ${props.length} proposal(s).` : orphans.length ? `Took over ${orphans.join(', ')}.` : 'Checking on the team.');
      break;
    }
    case 'compare':
      await E.text('Compared the solutions.');
      final = fence({ winner: process.env.FAKE_WINNER || team[1] || me, ranking: team, why: 'Simplest and complete.' });
      break;
    case 'conflict':
      if (process.env.FAKE_RESOLVE) resolveKeepingOurs(listed(prompt, 'conflicted in:'));
      final = process.env.FAKE_RESOLVE ? 'Resolved the conflicts.' : 'Looked at the conflicts.';
      await E.text(final);
      said = true;
      break;
    case 'direct': {
      const asked = /The user now writes to you directly:\n<<<\n([\s\S]*?)\n>>>/.exec(prompt)?.[1] ?? '';
      const change = /\b(change|add|fix|make)\b/i.test(asked);
      if (change) fs.writeFileSync(path.join(process.cwd(), `direct-${me}.md`), `${asked}\n`);
      final = change ? `Changed as you asked: ${asked}` : `You asked: ${asked}`;
      await E.text(final);
      said = true;
      break;
    }
    case 'summary':
      final = '## Final report\n- The team finished the work as planned.';
      await E.text(final);
      said = true;
      break;
    default:
      final = `Received: ${prompt.replace(/\[\[GC:[^\]]*\]\]/g, '').trim().slice(0, 160)}`;
      await E.text(final);
      said = true;
  }
  if (!said) await E.text(final);
  await E.done(true, final);
}

main();
