// Publishes every package to npm under @ncotb, rarely and by hand, apart from the viewer's deployment: from any
// machine with the full checkout (modules built: check-dist; the corpus, for the release check) and npm logged in as
// an @ncotb publisher (`npm login`), whoever runs it giving npm's 2FA as it asks. It refuses unless the tree is clean
// and HEAD is the release's tag (V<version>, pushed); runs the release check (npm-check.ts), then publishes the staged
// packages in dependency order, each with public access. A version already on npm is skipped, so a run cut short
// resumes where it stopped.
//   npm run publish-npm [-- --dry-run]   (--dry-run: npm publish --dry-run, no tag or login needed)

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const repo = path.resolve(import.meta.dirname, '..');
const dry = process.argv.includes('--dry-run');
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
const die = (why: string): never => {
  console.error(`publish-npm: ${why}`);
  process.exit(1);
};

const version = (JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')) as { version: string }).version;
const tag = `V${version}`;
if (!dry) {
  if (git('status', '--porcelain')) die('the tree has uncommitted changes');
  if (!git('tag', '--points-at', 'HEAD').split('\n').includes(tag)) die(`HEAD isn't tagged ${tag}`);
  if (!git('ls-remote', '--tags', 'origin', tag)) die(`${tag} isn't pushed`);
  const who = spawnSync('npm', ['whoami'], { encoding: 'utf8' });
  if (who.status !== 0) die('not logged in to npm: npm login');
  console.log(`publishing ${tag} as ${who.stdout.trim()}`);
}

// The release check stages and packs every package, and tries them as a dependent would.
const checked = spawnSync(process.execPath, [path.join(repo, 'scripts/npm-check.ts')], { stdio: 'inherit' });
if (checked.status !== 0) die('the release check failed');

// Dependency order: each package after the @ncotb packages it depends on.
const staged = path.join(repo, '.npm/packages');
const pkgs = fs.readdirSync(staged).map((d) => ({ dir: path.join(staged, d), ...(JSON.parse(fs.readFileSync(
  path.join(staged, d, 'package.json'), 'utf8')) as { name: string; version: string;
  dependencies?: Record<string, string>; peerDependencies?: Record<string, string> }) }));
const order: typeof pkgs = [];
const visit = (p: (typeof pkgs)[number], seen: Set<string>) => {
  if (order.includes(p)) return;
  if (seen.has(p.name)) die(`a dependency cycle through ${p.name}`);
  seen.add(p.name);
  for (const d of Object.keys({ ...p.dependencies, ...p.peerDependencies })) {
    const dep = pkgs.find((q) => q.name === d);
    if (dep) visit(dep, seen);
  }
  order.push(p);
};
for (const p of pkgs) visit(p, new Set());

for (const p of order) {
  if (p.version !== version) die(`${p.name} is ${p.version}, not ${version}`);
  const on = spawnSync('npm', ['view', `${p.name}@${p.version}`, 'version'], { encoding: 'utf8' });
  if (!dry && on.status === 0 && on.stdout.trim() === p.version) {
    console.log(`${p.name}@${p.version}: on npm already`);
    continue;
  }
  console.log(`${p.name}@${p.version}: publishing${dry ? ' (dry run)' : ''}`);
  const r = spawnSync('npm', ['publish', p.dir, '--access', 'public', ...(dry ? ['--dry-run'] : [])],
    { stdio: 'inherit' });
  if (r.status !== 0) die(`${p.name} failed: fix and run again (what's published is kept)`);
}
console.log(`${dry ? 'dry run: ' : ''}${order.length} packages ${dry ? 'would be ' : ''}published as ${tag}`);
