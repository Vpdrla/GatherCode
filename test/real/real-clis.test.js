// The real CLIs, run the way GatherCode runs them, against local stand-ins for their model APIs: no
// account, nothing leaves the machine. This is what the fake CLIs in the other tests cannot show: that
// each CLI still takes GatherCode's flags, lets a member call GatherCode's tools and run commands with
// permission "auto", and writes output GatherCode can read.
//   npm run test:real                             CLIs on your PATH; the ones you do not have are skipped
//   GC_REAL_CLIS=/dir/with/binaries npm run test:real
//   GC_REAL_REQUIRE=codex,claude npm run test:real   fail instead of skipping (CI)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getTool } from '../../src/tools/index.js';
import { probeCli } from '../../src/probe.js';
import { runTurn } from '../../src/runner.js';
import { Injector } from '../../src/workspace/inject.js';
import { tmpDir } from '../helpers.js';
import { startModel, DONE } from './model-servers.mjs';

const BRIDGE = { command: process.execPath, args: [path.join(path.dirname(fileURLToPath(import.meta.url)), 'whoami-mcp.mjs')], env: {} };
const DIRS = [...(process.env.GC_REAL_CLIS ?? '').split(path.delimiter), ...(process.env.PATH ?? '').split(path.delimiter)].filter(Boolean);
const find = (cmd) => DIRS.map((d) => path.join(d, cmd)).find((f) => fs.existsSync(f)) ?? null;
const required = new Set((process.env.GC_REAL_REQUIRE ?? '').split(',').filter(Boolean));

const json = (file, o) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(o));
};

// api: which stand-in; setup(account folder, url) → environment that points the CLI at it; model: its name there
const CLIS = {
  claude: { api: 'messages', setup: (dir, url) => ({ ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: 'sk-ant-fake', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1' }) },
  codex: {
    api: 'responses',
    setup: (dir, url) => {
      fs.writeFileSync(path.join(dir, 'config.toml'), `model = "fake-model"\nmodel_provider = "fake"\n[model_providers.fake]\nname = "fake"\nbase_url = "${url}/v1"\nwire_api = "responses"\nenv_key = "FAKE_KEY"\n`);
      return { FAKE_KEY: 'k9' };
    },
  },
  opencode: {
    api: 'chat',
    setup: (dir, url, env) => {
      json(path.join(env.XDG_CONFIG_HOME, 'opencode', 'opencode.json'), { model: 'fake/fake-model', small_model: 'fake/fake-model', provider: { fake: { npm: '@ai-sdk/openai-compatible', name: 'fake', options: { baseURL: `${url}/v1`, apiKey: 'k9' }, models: { 'fake-model': { name: 'fake' } } } } });
      return {};
    },
  },
  gemini: {
    api: 'gemini',
    model: 'gemini-2.5-flash',
    setup: (dir, url) => {
      json(path.join(dir, '.gemini', 'settings.json'), { security: { auth: { selectedType: 'gemini-api-key' } } });
      return { GEMINI_API_KEY: 'k9', GOOGLE_GEMINI_BASE_URL: url };
    },
  },
  qwen: {
    api: 'chat',
    model: 'fake-model',
    setup: (dir, url) => {
      json(path.join(dir, 'settings.json'), { security: { auth: { selectedType: 'openai' } }, model: { name: 'fake-model' } });
      return { OPENAI_API_KEY: 'k9', OPENAI_BASE_URL: `${url}/v1` };
    },
  },
  copilot: { api: 'chat', setup: (dir, url) => ({ COPILOT_OFFLINE: 'true', COPILOT_PROVIDER_BASE_URL: `${url}/v1`, COPILOT_PROVIDER_API_KEY: 'k9', COPILOT_MODEL: 'fake-model' }) },
  agy: {
    api: 'gemini',
    setup: (dir, url) => {
      json(path.join(dir, 'home', '.gemini', 'antigravity-cli', 'settings.json'), { modelProvider: 'gemini' });
      return { GEMINI_API_KEY: 'k9', GOOGLE_GEMINI_BASE_URL: url };
    },
  },
};

// One member, its own account folder and git folder. turn(call) runs a turn as Member does.
async function member(id, bin, { permission = 'auto' } = {}) {
  const tool = getTool(id);
  const cli = CLIS[id];
  const root = tmpDir(`gc-real-${id}-`);
  const dir = path.join(root, 'work');
  const account = path.join(root, 'account');
  fs.mkdirSync(dir);
  fs.mkdirSync(account);
  execFileSync('git', ['init', '-q', dir]);
  // a clean environment: no sign-in, setting or session of the person running this reaches the CLI
  const env = { PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`, HOME: root, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost', ...tool.accountEnv(account) };
  for (const v of Object.values(env)) if (typeof v === 'string' && v.startsWith(account)) fs.mkdirSync(v, { recursive: true });
  const { flags } = await probeCli(bin, [], { helpArgs: tool.helpArgs, timeoutMs: 30_000 });
  const turn = async (call, { sessionId = null, command = '', reported } = {}) => {
    const model = await startModel(cli.api, { call, command });
    const injector = new Injector(dir);
    const events = [];
    try {
      const provider = cli.setup(account, model.url, env);
      const argOpts = (await tool.prepare({ member: 'm1', dir, accountDir: account, sessionDir: path.join(root, 'session'), injector, bridge: BRIDGE, mcpServers: {}, untrusted: false, rules: 'Be brief.', defaultAgents: {} })) ?? {};
      const args = tool.buildArgs({ sessionId, permission, model: cli.model, argOpts, autoMode: false, timeoutMin: 2 }, flags);
      const r = await runTurn({ command: bin, args, stdin: tool.stdin('go'), cwd: dir, env: { ...env, ...provider, ...(argOpts.env ?? {}) }, parser: tool.createParser(), onEvent: (e) => events.push(e), timeoutMs: 60_000, reported });
      const what = `\n${bin} ${args.join(' ')}\n${JSON.stringify({ ok: r.ok, text: r.text, error: r.error })}\n${events.filter((e) => ['tool', 'tool_result', 'error', 'stderr'].includes(e.type)).map((e) => `${e.type} ${e.name ?? e.output ?? e.text}`.slice(0, 400)).join('\n')}\ntools offered: ${[...model.asked].join(', ')}`;
      return { ...r, events, what };
    } finally {
      await injector.restoreAll();
      await model.close();
    }
  };
  return { tool, dir, flags, turn };
}

for (const id of Object.keys(CLIS)) {
  const bin = find(getTool(id).defaultCommand);
  if (!bin && required.has(id)) test(id, () => assert.fail(`${id} is required (GC_REAL_REQUIRE) but was not found`));
  const opts = { skip: bin ? false : `${id} is not installed`, timeout: 120_000 };

  test(`${id}: has the flags GatherCode needs`, opts, async () => {
    const { tool, flags } = await member(id, bin);
    const missing = tool.requiredFlags.filter((f) => !flags?.has(f));
    assert.deepEqual(missing, []);
  });

  test(`${id}: calls a GatherCode tool, answers, and continues the same conversation`, opts, async () => {
    const m = await member(id, bin);
    const r = await m.turn('mcp');
    assert.equal(r.ok, true, r.what);
    assert.match(r.text, new RegExp(DONE), r.what);
    const call = r.events.find((e) => e.type === 'tool' && /whoami/.test(e.name));
    assert.ok(call, `the call is shown${r.what}`);
    const out = r.events.find((e) => e.type === 'tool_result');
    assert.equal(out?.ok, true, `the call was allowed${r.what}`);
    assert.match(out.output, /You are tester/, r.what);
    assert.ok(r.usage.output > 0, `tokens are counted${r.what}`);
    if (id !== 'copilot') assert.ok(r.usage.input > 0, `tokens are counted${r.what}`); // Copilot CLI does not report them
    const again = await m.turn('none', { sessionId: r.sessionId });
    assert.equal(again.ok, true, again.what);
    assert.equal(again.sessionId, r.sessionId, 'the same conversation');
    assert.deepEqual(fs.readdirSync(m.dir), ['.git'], 'nothing of GatherCode is left in the folder');
  });

  test(`${id}: runs a command in its folder with permission auto`, opts, async () => {
    const m = await member(id, bin);
    const r = await m.turn('shell', { command: 'echo hi > made.txt' });
    assert.equal(r.ok, true, r.what);
    assert.ok(fs.existsSync(path.join(m.dir, 'made.txt')), `the command ran${r.what}`);
  });
}

const claude = find('claude');
test('claude: a turn waits for the command it left in the background', { skip: claude ? false : 'claude is not installed', timeout: 120_000 }, async () => {
  const m = await member('claude', claude);
  const r = await m.turn('background', { command: 'sleep 4; echo built > built.txt' });
  assert.equal(r.text, DONE, r.what);
  assert.ok(fs.existsSync(path.join(m.dir, 'built.txt')), 'the command finished');
  assert.ok(r.events.some((e) => e.type === 'background' && e.tasks.length === 1));
});
