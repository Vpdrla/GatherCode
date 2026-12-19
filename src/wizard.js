// `gathercode init`: a short first-run setup. Finds the installed CLIs, registers accounts and
// opens each tool's own sign-in, then (optionally) writes a team file for this folder.
// ask(question) → Promise<string> and login({ tool, name }) → Promise<{ ok, code?, error? }> are injected.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TOOLS, getTool } from './tools/index.js';
import { probeTools } from './team/setup.js';
import { loadTeam, saveTeam, defaultTeam, teamFile } from './team/config.js';

const yes = (answer, dflt) => {
  const a = String(answer ?? '').trim().toLowerCase();
  return a ? /^y(es)?$/.test(a) : dflt;
};
const an = (word) => (/^[aeiou]/i.test(word) ? `an ${word}` : `a ${word}`);

const hasFiles = (dir) => {
  try {
    return fs.readdirSync(dir).length > 0;
  } catch {
    return false;
  }
};
// ~/.claude rather than /home/me/.claude
const tilde = (p, home) => (home && (p === home || p.startsWith(home + path.sep)) ? `~${p.slice(home.length)}` : p);

function freeName(accounts, tool, base = 'main') {
  if (!accounts.get(tool, base)) return base;
  for (let i = 2; ; i++) if (!accounts.get(tool, `${base}-${i}`)) return `${base}-${i}`;
}

export async function runWizard({ accounts, toolCfgs = {}, workspace, ask, login, log = console.log, capabilities = null }) {
  log('GatherCode setup');
  log(`Accounts live in separate folders under ${accounts.home}. Each tool signs in with its own login screen;`);
  log('GatherCode never reads or sends your login files.\n');

  const ids = Object.keys(TOOLS);
  const caps = await probeTools(ids, toolCfgs, capabilities);
  const installed = ids.filter((id) => caps.get(id)?.installed);
  for (const id of ids) {
    const t = getTool(id);
    const c = caps.get(id);
    log(c?.installed ? `  ✓ ${t.label}: ${c.version || 'installed'}` : `  ✗ ${t.label}: not installed. Install: ${t.install}`);
  }
  log('');
  if (!installed.length) {
    log('No supported CLI is installed yet. Install at least one of the tools above, then run gathercode init again.');
    log('To look around first without any account: gathercode --mock');
    return { ok: false, added: [] };
  }

  const added = [];
  for (const id of installed) {
    const t = getTool(id);
    const existing = accounts.list(id);
    // already set up on this computer: offer to use that login as it is
    const sysDir = !existing.length && t.systemDir ? t.systemDir({ home: accounts.userHome ?? os.homedir(), env: accounts.env ?? process.env }) : null;
    let mine = null;
    if (sysDir && hasFiles(sysDir) && yes(await ask(`${t.label} is already set up on this computer (${tilde(sysDir, accounts.userHome)}). Use that login, with your plugins and settings as they are? [Y/n] `), true)) {
      mine = accounts.add(id, freeName(accounts, id, 'mine'), { system: true });
      added.push(mine);
      log(`  ✓ ${t.label}: using your own login (account "${mine.name}").\n`);
    }
    let more = mine
      ? yes(await ask(`Add another ${t.label} account (a separate login)? [y/N] `), false)
      : existing.length
      ? yes(await ask(`You have ${existing.length} ${t.label} account${existing.length === 1 ? '' : 's'} (${existing.map((a) => a.name).join(', ')}). Add another? [y/N] `), false)
      : yes(await ask(`Add ${an(t.label)} account? [Y/n] `), true);
    while (more) {
      const dflt = freeName(accounts, id);
      let name = String((await ask(`Name for this ${t.label} account [${dflt}]: `)) ?? '').trim() || dflt;
      if (accounts.get(id, name)) {
        log(`  ${id} account "${name}" already exists; using ${freeName(accounts, id, name)} instead.`);
        name = freeName(accounts, id, name);
      }
      const acct = accounts.add(id, name);
      added.push(acct);
      log(`\n  Opening the ${t.label} sign-in for "${name}". ${t.login().hint}`);
      const r = await login({ tool: id, name });
      if (r?.ok) log(`  ✓ ${t.label} account "${name}" is ready.\n`);
      else log(`  ! The sign-in did not finish (${r?.error ?? `exit ${r?.code ?? '?'}`}). The account is saved; sign in later with: gathercode account login ${id} ${name}\n`);
      more = yes(await ask(`Add another ${t.label} account? [y/N] `), false);
    }
  }

  if (!accounts.list().length) {
    log('No accounts were added. Run gathercode init again when you are ready.');
    return { ok: false, added };
  }

  let file = null;
  if (loadTeam(workspace)) {
    file = teamFile(workspace);
    log(`Keeping your team file: ${file}`);
  } else if (yes(await ask(`Write .gathercode/team.json in ${workspace} so you can edit roles and models (one member per account, at least three members)? [Y/n] `), true)) {
    file = saveTeam(workspace, defaultTeam(accounts));
    log(`Wrote ${file}`);
  } else {
    log('No team file: GatherCode builds the team from your accounts (at least three members, each with starter roles). Change that any time with /team and /role give.');
  }

  log('\nAll set. Check everything with: gathercode doctor');
  log('Then start a team in your project folder: gathercode "describe the task"');
  return { ok: true, added, teamFile: file };
}
