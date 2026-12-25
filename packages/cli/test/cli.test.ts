import { spawnSync } from 'node:child_process';
import { realpathSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

const CLI = fileURLToPath(new URL('../src/index.ts', import.meta.url));
const PKG_DIR = fileURLToPath(new URL('..', import.meta.url));
// Absolute tsx loader URL so the CLI can be spawned from any working directory.
const TSX = import.meta.resolve('tsx');

interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function run(args: string[], opts: { input?: string; cwd?: string } = {}): CliResult {
  const res = spawnSync(process.execPath, ['--import', TSX, CLI, ...args], {
    cwd: opts.cwd ?? PKG_DIR,
    input: opts.input,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
    timeout: 60000,
  });
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

let work = '';
let wav16 = '';

beforeAll(() => {
  spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/copy-skills.mjs', import.meta.url))], {
    cwd: PKG_DIR,
    encoding: 'utf8',
  });
  work = mkdtempSync(join(tmpdir(), 'instrum-cli-test-'));
  // Production piano demo, 16-bit WAV, quiet summary so stdout is pure stats JSON.
  wav16 = join(work, 'piano-demo.wav');
  const res = run(['demo', 'piano-grand', '-o', wav16, '--sample-rate', '24000', '--quiet', '--stats']);
  if (res.status !== 0) throw new Error(`beforeAll demo failed: ${res.stderr}\n${res.stdout}`);
});

describe('instrum CLI', () => {
  it('prints version and help', () => {
    const version = run(['--version']);
    expect(version.status).toBe(0);
    expect(version.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
    const help = run(['--help']);
    expect(help.status).toBe(0);
    for (const cmd of ['list', 'inspect', 'render', 'demo', 'play', 'init', 'skills', 'envs']) {
      expect(help.stdout).toContain(cmd);
    }
  });

  it('lists instruments with --json and grouped text output', () => {
    const json = run(['list', '--json']);
    expect(json.status).toBe(0);
    const list = JSON.parse(json.stdout) as Array<{ id: string; family: string; articulations: unknown[]; params: unknown[] }>;
    expect(Array.isArray(list)).toBe(true);
    expect(list.length).toBeGreaterThanOrEqual(3);
    const piano = list.find((i) => i.id === 'piano-grand');
    expect(piano).toBeTruthy();
    expect(piano!.family).toBe('keys');
    expect(piano!.articulations.length).toBeGreaterThanOrEqual(3);
    expect(piano!.params.length).toBeGreaterThanOrEqual(3);

    const text = run(['list']);
    expect(text.status).toBe(0);
    expect(text.stdout).toContain('piano-grand');
    expect(text.stdout).toContain('Violin');
  });

  it('filters the list by family and search', () => {
    const strings = run(['list', '--family', 'strings', '--json']);
    const items = JSON.parse(strings.stdout) as Array<{ family: string; id: string }>;
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((i) => i.family === 'strings')).toBe(true);
    expect(items.some((i) => i.id === 'violin')).toBe(true);

    const search = run(['list', '--search', 'violin', '--json']);
    const found = JSON.parse(search.stdout) as Array<{ id: string }>;
    expect(found.some((i) => i.id === 'violin')).toBe(true);
  });

  it('inspects an instrument in human and JSON form', () => {
    const json = run(['inspect', 'piano-grand', '--json']);
    expect(json.status).toBe(0);
    const def = JSON.parse(json.stdout) as {
      id: string;
      render?: unknown;
      params: Array<{ key: string }>;
      articulations: Array<{ id: string }>;
      demos: Array<{ name: string; events: unknown[] }>;
    };
    expect(def.id).toBe('piano-grand');
    expect(def.render).toBeUndefined(); // functions are not JSON serialisable
    expect(def.params.map((p) => p.key)).toContain('brightness');
    expect(def.articulations.map((a) => a.id)).toContain('pedal');
    expect(def.demos.length).toBeGreaterThan(0);

    const human = run(['inspect', 'piano-grand']);
    expect(human.status).toBe(0);
    expect(human.stdout).toContain('Concert Grand Piano');
    expect(human.stdout).toContain('Variables (6)');
    expect(human.stdout).toContain('Articulations (5)');

    const unknown = run(['inspect', 'piano-grnad']);
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toContain('Unknown instrument "piano-grnad"');
    expect(unknown.stderr).toContain('Did you mean "piano-grand"');
  });

  it('lists environments', () => {
    const res = run(['envs', '--json']);
    expect(res.status).toBe(0);
    const envs = JSON.parse(res.stdout) as Array<{ id: string; tail: number }>;
    const hall = envs.find((e) => e.id === 'hall');
    expect(hall).toBeTruthy();
    expect(hall!.tail).toBeGreaterThan(1);
    const human = run(['envs']);
    expect(human.status).toBe(0);
    expect(human.stdout).toContain('cathedral');
  });

  it('renders an instrument demo to WAV and reports stats', () => {
    const res = run([
      'demo',
      'piano-grand',
      '-o',
      join(work, 'piano-24.wav'),
      '--sample-rate',
      '24000',
      '--bit-depth',
      '24',
      '--quiet',
      '--stats',
    ]);
    expect(res.status).toBe(0);
    const stats = JSON.parse(res.stdout) as {
      title: string;
      events: number;
      durationSec: number;
      sampleRate: number;
      nonFinite: number;
      peakDb: number;
      rmsDb: number;
      silent: boolean;
    };
    expect(stats.sampleRate).toBe(24000);
    expect(stats.events).toBeGreaterThanOrEqual(8);
    expect(stats.durationSec).toBeGreaterThan(3);
    expect(stats.nonFinite).toBe(0);
    expect(stats.silent).toBe(false);
    expect(stats.peakDb).toBeGreaterThan(-2);
    expect(stats.peakDb).toBeLessThanOrEqual(0.01);
    expect(stats.rmsDb).toBeLessThan(stats.peakDb);

    const bytes = readFileSync(join(work, 'piano-24.wav'));
    expect(bytes.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(bytes.subarray(8, 12).toString('ascii')).toBe('WAVE');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(view.getUint32(24, true)).toBe(24000);
    expect(view.getUint16(34, true)).toBe(24);
  });

  it('renders a score from stdin and supports --no-normalize + --env override', () => {
    const score = JSON.stringify({
      title: 'Stdin Test',
      bpm: 150,
      instrument: 'violin',
      events: [
        { note: 'C4', at: 0, duration: 0.5, velocity: 0.7 },
        { note: 'E4', at: 0.5, duration: 0.5, velocity: 0.7 },
        { note: 'G4', at: 1, duration: 1.5, velocity: 0.85, articulation: 'pizzicato' },
      ],
    });
    const out = join(work, 'stdin.wav');
    const res = run(['render', '-', '-o', out, '--sample-rate', '22050', '--quiet', '--stats', '--env', 'studio'], {
      input: score,
      cwd: work,
    });
    expect(res.status).toBe(0);
    const stats = JSON.parse(res.stdout) as { title: string; events: number; sampleRate: number; peakDb: number; durationSec: number };
    expect(stats.title).toBe('Stdin Test');
    expect(stats.events).toBe(3);
    expect(stats.sampleRate).toBe(22050);
    expect(stats.peakDb).toBeCloseTo(-1, 1);
    expect(stats.durationSec).toBeGreaterThan(0.8);
    expect(stats.durationSec).toBeLessThan(8);
    expect(existsSync(out)).toBe(true);

    const raw = run(['render', '-', '-o', join(work, 'raw.wav'), '--sample-rate', '22050', '--no-normalize', '--env', 'dry', '--quiet', '--stats'], {
      input: score,
      cwd: work,
    });
    expect(raw.status).toBe(0);
    const rawStats = JSON.parse(raw.stdout) as { peakDb: number; durationSec: number };
    // Unnormalized raw level differs from the default normalized -1 dBFS peak.
    expect(rawStats.peakDb).not.toBeCloseTo(-1, 1);
    expect(rawStats.peakDb).toBeLessThan(3);
  });

  it('returns helpful errors for invalid songs', () => {
    const badInstrument = run(['render', '-', '-o', join(work, 'bad.wav'), '--quiet'], {
      input: JSON.stringify({ instrument: 'definitely-not-real', events: [{ note: 'C4' }] }),
      cwd: work,
    });
    expect(badInstrument.status).toBe(1);
    expect(badInstrument.stderr).toContain('Error:');
    expect(badInstrument.stderr).toContain('Unknown instrument "definitely-not-real"');

    const badVar = run(['render', '-', '-o', join(work, 'bad.wav'), '--quiet'], {
      input: JSON.stringify({
        instrument: 'piano-grand',
        events: [{ note: 'C4', params: { not_a_variable: 1 } }],
      }),
      cwd: work,
    });
    expect(badVar.status).toBe(1);
    expect(badVar.stderr).toContain('Unknown variable "not_a_variable"');

    const badJson = run(['render', '-'], { input: '{ nope', cwd: work });
    expect(badJson.status).toBe(1);
    expect(badJson.stderr).toContain('invalid JSON');

    const missing = run(['render', join(work, 'missing.json')], { cwd: work });
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('Input file not found');

    const badEnv = run(['demo', 'piano-grand', '--env', 'space-station', '--quiet'], { cwd: work });
    expect(badEnv.status).toBe(1);
    expect(badEnv.stderr).toContain('Unknown environment "space-station"');
  });

  it('accepts notes as an alias for events', () => {
    const out = join(work, 'notes-alias.wav');
    const res = run(['render', '-', '-o', out, '--sample-rate', '16000', '--quiet', '--stats'], {
      input: JSON.stringify({ instrument: 'piano-grand', notes: [{ note: 'C4' }, { note: 'E4', at: 1 }] }),
      cwd: work,
    });
    expect(res.status).toBe(0);
    const stats = JSON.parse(res.stdout) as { events: number };
    expect(stats.events).toBe(2);
  });

  it('initialises starter songs (JSON and TypeScript) that render', () => {
    const res = run(['init', 'my-first-song', '--instrument', 'piano-grand'], { cwd: work });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('Created my-first-song.json');
    const file = join(work, 'my-first-song.json');
    const song = JSON.parse(readFileSync(file, 'utf8')) as { tracks: Array<{ instrument: string; events: unknown[] }>; title: string };
    expect(song.tracks[0]!.instrument).toBe('piano-grand');
    expect(song.tracks[0]!.events.length).toBeGreaterThanOrEqual(3);

    const rendered = run(['render', file, '--sample-rate', '16000', '--quiet', '--stats'], { cwd: work });
    expect(rendered.status).toBe(0);
    expect(existsSync(join(work, 'my-first-song.wav'))).toBe(true);

    // Without --force, refuse to overwrite.
    const again = run(['init', 'my-first-song'], { cwd: work });
    expect(again.status).toBe(1);
    expect(again.stderr).toContain('already exists');

    const ts = run(['init', 'code-song', '--instrument', 'violin', '--ts'], { cwd: work });
    expect(ts.status).toBe(0);
    const tsFile = readFileSync(join(work, 'code-song.ts'), 'utf8');
    expect(tsFile).toContain("from '@instrum-music/core'");
    expect(tsFile).toContain("import '@instrum-music/instruments'");
    expect(tsFile).toContain('renderComposition');
    expect(tsFile).toContain('"instrument": "violin"');
  });

  it('bundles and installs agent skills', () => {
    const list = run(['skills']);
    expect(list.status).toBe(0);
    expect(list.stdout).toContain('instrum-music');
    expect(list.stdout).toContain('instrum-compose');
    expect(list.stdout).toContain('instrum-sound-design');

    const show = run(['skills', 'show', 'instrum-music']);
    expect(show.status).toBe(0);
    expect(show.stdout).toContain('name: instrum-music');
    expect(show.stdout).toContain('instru');
    expect(show.stdout).toContain('instrum render');

    const dest = join(work, 'installed-skills');
    const install = run(['skills', 'install', '--dir', dest]);
    expect(install.status).toBe(0);
    expect(existsSync(join(dest, 'instrum-music', 'SKILL.md'))).toBe(true);
    expect(existsSync(join(dest, 'instrum-music', 'references', 'composition-format.md'))).toBe(true);
    expect(existsSync(join(dest, 'instrum-compose', 'SKILL.md'))).toBe(true);

    const skipped = run(['skills', 'install', '--dir', dest]);
    expect(skipped.status).toBe(0);
    expect(skipped.stdout).toContain('skipped instrum-music');
    const forced = run(['skills', 'install', '--dir', dest, '--force']);
    expect(forced.stdout).toContain('installed instrum-music');

    const missing = run(['skills', 'show', 'nope']);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('Unknown skill "nope"');
  });

  it('writes WAV bytes to stdout when --out is "-"', () => {
    const score = JSON.stringify({ instrument: 'piano-grand', events: [{ note: 'C4', duration: 0.5 }] });
    const res = spawnSync(
      process.execPath,
      ['--import', TSX, CLI, 'render', '-', '-o', '-', '--sample-rate', '8000', '--quiet', '--stats'],
      { cwd: work, input: score, env: { ...process.env, NO_COLOR: '1' }, maxBuffer: 50 * 1024 * 1024 },
    );
    expect(res.status).toBe(0);
    const buf = res.stdout as Buffer;
    expect(buf.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(buf.subarray(8, 12).toString('ascii')).toBe('WAVE');
    // Stats go to stderr when the WAV owns stdout.
    const stats = JSON.parse((res.stderr as Buffer).toString('utf8')) as { sampleRate: number };
    expect(stats.sampleRate).toBe(8000);
  });
});

describe('guided and unattended generation', () => {
  it('previews from machine-readable choices without creating files', () => {
    const choices = JSON.parse(run(['styles', '--json']).stdout);
    expect(choices.styles.map((s: { style: string }) => s.style)).toContain('jazz');
    const result = run(['make', '--style', 'jazz', '--plan', '--json'], { cwd: work });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).style).toBe('jazz');
    expect(existsSync(join(work, 'jazz.wav'))).toBe(false);
  });

  it('accepts defaults and retries invalid wizard entries', { timeout: 30000 }, () => {
    const result = run(['wizard'], { cwd: work, input: 'invalid\n2\n\n1\n4\npiano\nmy-song\n' });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(work, 'my-song.wav')).toString('ascii', 0, 4)).toBe('RIFF');
    const score = JSON.parse(readFileSync(join(work, 'my-song.json'), 'utf8'));
    expect(score.title).toBe('warm acoustic');
    expect(score.tracks[0].instrument).toBe('piano-grand');
    expect(run(['wizard'], { cwd: work, input: '' }).status).toBe(1);
  });

  it('saves an editable score and respects collisions', () => {
    const args = ['generate', 'rock', '--score-only', '--json', '--bars', '4', '-o', 'riff'];
    const first = run(args, { cwd: work });
    expect(JSON.parse(first.stdout).score).toBe(realpathSync(join(work, 'riff.json')));
    expect(existsSync(join(work, 'riff.wav'))).toBe(false);
    expect(run(args, { cwd: work }).status).toBe(1);
    expect(run([...args, '--force'], { cwd: work }).status).toBe(0);
  });
});
