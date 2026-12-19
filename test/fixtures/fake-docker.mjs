// A stand-in for the docker CLI in tests: `run` runs the command on this machine with only the
// environment the real container would get (-e NAME from this process's env, plus PATH), in -w.
// Every call is appended to FAKE_DOCKER_LOG as JSON.
import fs from 'node:fs';
import { spawn } from 'node:child_process';

const args = process.argv.slice(2);
if (process.env.FAKE_DOCKER_LOG) fs.appendFileSync(process.env.FAKE_DOCKER_LOG, `${JSON.stringify({ args, cwd: process.cwd() })}\n`);
if (args[0] === 'image' && args[1] === 'inspect') process.exit(process.env.FAKE_DOCKER_NO_IMAGE ? 1 : 0);
if (args[0] === 'rm' || args[0] === 'version' || args[0] === 'info') process.exit(0);
if (args[0] === 'build') process.exit(fs.existsSync(`${args.at(-1)}/Dockerfile`) ? 0 : 1);
if (args[0] !== 'run') process.exit(2);
const withValue = new Set(['--name', '--network', '--user', '-w', '-v', '-e', '--add-host', '--mount', '--entrypoint']);
let i = 1;
let cwd = process.cwd();
let entrypoint = null;
const env = { PATH: process.env.PATH };
for (; i < args.length; i++) {
  const a = args[i];
  if (!a.startsWith('-')) break;
  if (withValue.has(a)) {
    const v = args[++i];
    if (a === '-w') cwd = v;
    if (a === '--entrypoint') entrypoint = v;
    if (a === '-e' && v.includes('=')) env[v.slice(0, v.indexOf('='))] = v.slice(v.indexOf('=') + 1);
    else if (a === '-e') env[v] = process.env[v] ?? '';
  }
}
const [image, ...more] = args.slice(i);
const [command, ...rest] = entrypoint ? [entrypoint, ...more] : more;
if (!image || !command) process.exit(2);
const child = spawn(command, rest, { cwd, env, stdio: 'inherit' });
child.on('exit', (code, sig) => process.exit(code ?? (sig ? 1 : 0)));
