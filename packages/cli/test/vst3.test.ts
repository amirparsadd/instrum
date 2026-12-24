import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const CLI = fileURLToPath(new URL('../src/index.ts', import.meta.url));
const TSX = import.meta.resolve('tsx');
const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const HOST = join(REPO_ROOT, 'native/host/build/instrum-host');
const VST3_DIR = join(REPO_ROOT, 'native/vst3/build/VST3/Release');
const HAS_NATIVE = existsSync(HOST) && existsSync(join(VST3_DIR, 'Instrum-piano-grand.vst3'));

function run(args: string[], cwd: string, extraEnv: Record<string, string> = {}) {
  const res = spawnSync(process.execPath, ['--import', TSX, CLI, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', INSTRUM_VST3_PATH: VST3_DIR, ...extraEnv },
    timeout: 180000,
  });
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

describe('instrum-native VST3 integration', () => {
  it('reports a clear error when instrum-host cannot be found', () => {
    const dir = mkdtempSync(join(tmpdir(), 'instrum-vst3-nohost-'));
    const res = run(['plugins', 'scan'], dir, { INSTRUM_HOST: join(dir, 'missing-instrum-host') });
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/INSTRUM_HOST|instrum-host/);
  });
});

describe.skipIf(!HAS_NATIVE)('instrum plugins & VST3 tracks (native build present)', () => {
  const work = mkdtempSync(join(tmpdir(), 'instrum-vst3-cli-'));

  it('scans and inspects plugins through instrum-host', () => {
    const scan = run(['plugins', 'scan', '--json'], work);
    expect(scan.status).toBe(0);
    const scanned = JSON.parse(scan.stdout) as { plugins: Array<{ path: string; classes: Array<{ name: string; isInstrument: boolean }> }> };
    const names = scanned.plugins.flatMap((p) => p.classes.map((c) => c.name));
    expect(names).toContain('Concert Grand Piano');
    expect(scanned.plugins.some((p) => p.classes.some((c) => c.name === 'Concert Grand Piano' && c.isInstrument))).toBe(true);

    const inspect = run(['plugins', 'inspect', 'Instrum-piano-grand', '--json'], work);
    expect(inspect.status).toBe(0);
    const info = JSON.parse(inspect.stdout) as { name: string; audioOutputChannels: number; parameters: Array<{ id: number; title: string }> };
    expect(info.name).toBe('Concert Grand Piano');
    expect(info.audioOutputChannels).toBe(2);
    expect(info.parameters.map((p) => p.title)).toEqual(
      expect.arrayContaining(['Brightness', 'Articulation']),
    );
    expect(info.parameters.find((p) => p.title === 'Articulation')!.id).toBe(4096);

    const human = run(['plugins', 'scan'], work);
    expect(human.status).toBe(0);
    expect(human.stdout).toMatch(/Concert Grand Piano/);
    expect(human.stdout).toMatch(/VST3 bundle/);
  });

  it('renders a composition that mixes engine tracks and VST3 tracks', () => {
    const song = {
      title: 'Mixed Song',
      bpm: 120,
      tracks: [
        {
          name: 'Bass',
          instrument: 'bass-electric',
          gain: 0.8,
          events: [{ note: 'E1', at: 0, duration: 1, velocity: 0.85, articulation: 'finger' }],
        },
        {
          name: 'Piano',
          vst3: { plugin: 'Instrum-piano-grand', params: { brightness: 0.7 } },
          gain: 0.9,
          pan: -0.1,
          events: [
            { note: 60, at: 0, duration: 0.5, velocity: 0.75 },
            { note: 64, at: 1, duration: 1, velocity: 0.7 },
          ],
        },
      ],
    };
    const songPath = join(work, 'mixed.json');
    writeFileSync(songPath, JSON.stringify(song));
    const out = join(work, 'mixed.wav');
    const res = run(['render', songPath, '-o', out, '--sample-rate', '24000', '--quiet', '--stats'], work);
    expect(res.status).toBe(0);
    const stats = JSON.parse(res.stdout) as { tracks: number; events: number; instruments: string[]; silent: boolean; nonFinite: number; durationSec: number };
    expect(stats).toMatchObject({ tracks: 2, events: 3, silent: false, nonFinite: 0 });
    expect(stats.instruments).toEqual(['bass-electric', 'vst3:Instrum-piano-grand']);
    // The 2-beat VST3 note lasts 1 s at 120 BPM; its ring-out must not be cut off by the shorter engine track.
    expect(stats.durationSec).toBeGreaterThan(1.1);
    const wav = readFileSync(out);
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.length).toBeGreaterThan(10000);
  });

  it('renders a composition made of VST3 tracks only', () => {
    const songPath = join(work, 'vst-only.json');
    writeFileSync(
      songPath,
      JSON.stringify({
        title: 'VST only',
        tracks: [
          {
            vst3: 'Instrum-drum-kit',
            events: [
              { note: 60, at: 0, duration: 0.25, velocity: 0.9 },
              { note: 60, at: 0.5, duration: 0.25, velocity: 0.8 },
            ],
          },
          {
            vst3: { plugin: 'Instrum-synth-lead', params: { 4096: 0 } },
            events: [{ note: 69, at: 0, duration: 1, velocity: 0.7 }],
          },
        ],
      }),
    );
    const out = join(work, 'vst-only.wav');
    const res = run(['render', songPath, '-o', out, '--sample-rate', '24000', '--quiet', '--stats'], work);
    expect(res.status).toBe(0);
    const stats = JSON.parse(res.stdout) as { tracks: number; events: number; instruments: string[]; silent: boolean; nonFinite: number; durationSec: number };
    expect(stats).toMatchObject({ tracks: 2, events: 3, silent: false, nonFinite: 0 });
    expect(stats.instruments).toEqual(['vst3:Instrum-drum-kit', 'vst3:Instrum-synth-lead']);
    // Trailing silence is trimmed: the file should be far shorter than the generous host window.
    expect(stats.durationSec).toBeLessThan(6);
    expect(stats.durationSec).toBeGreaterThan(1);
  });

  it('applies the composition environment to the whole mix, VST3 stems included', () => {
    const base = {
      title: 'env',
      tracks: [{ vst3: 'Instrum-piano-grand', events: [{ note: 60, at: 0, duration: 1, velocity: 0.8 }] }],
    };
    const dryPath = join(work, 'env-dry.json');
    const hallPath = join(work, 'env-hall.json');
    writeFileSync(dryPath, JSON.stringify({ ...base, environment: 'dry' }));
    writeFileSync(hallPath, JSON.stringify({ ...base, environment: 'hall' }));
    const dry = run(['render', dryPath, '-o', join(work, 'env-dry.wav'), '--sample-rate', '24000', '--quiet', '--stats'], work);
    const hall = run(['render', hallPath, '-o', join(work, 'env-hall.wav'), '--sample-rate', '24000', '--quiet', '--stats'], work);
    expect(dry.status).toBe(0);
    expect(hall.status).toBe(0);
    const dryStats = JSON.parse(dry.stdout) as { durationSec: number; silent: boolean };
    const hallStats = JSON.parse(hall.stdout) as { durationSec: number; silent: boolean };
    expect(hallStats.silent).toBe(false);
    // The hall tail extends the VST3-only render and changes its samples.
    expect(hallStats.durationSec).toBeGreaterThan(dryStats.durationSec + 0.5);
    const dryWav = readFileSync(join(work, 'env-dry.wav'));
    const hallWav = readFileSync(join(work, 'env-hall.wav'));
    expect(hallWav.length).toBeGreaterThan(dryWav.length);
    const common = Math.min(hallWav.length, dryWav.length);
    expect(hallWav.subarray(44, common).equals(dryWav.subarray(44, common))).toBe(false);
  });

  it('reports helpful errors for unknown plugins and parameters', () => {
    const badPlugin = join(work, 'bad-plugin.json');
    writeFileSync(badPlugin, JSON.stringify({ tracks: [{ vst3: 'Definitely Not A Plugin', events: [{ note: 60, at: 0, duration: 1 }] }] }));
    const unknown = run(['render', badPlugin, '-o', join(work, 'x.wav')], work);
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toMatch(/no VST3 plugin matching "Definitely Not A Plugin"/);

    const badParam = join(work, 'bad-param.json');
    writeFileSync(
      badParam,
      JSON.stringify({ tracks: [{ vst3: { plugin: 'Instrum-piano-grand', params: { wobble: 0.5 } }, events: [{ note: 60, at: 0, duration: 0.2 }] }] }),
    );
    const param = run(['render', badParam, '-o', join(work, 'y.wav')], work);
    expect(param.status).toBe(1);
    expect(param.stderr).toMatch(/Unknown parameter "wobble"/);
    expect(param.stderr).toMatch(/Brightness/);
  });

  it('rejects VST3 tracks in the pure library renderer with a clear pointer to the CLI', () => {
    const lib = join(work, 'lib.mjs');
    writeFileSync(
      lib,
      `import { renderComposition } from ${JSON.stringify(join(REPO_ROOT, 'packages/core/dist/index.js'))};\n` +
        `try { renderComposition({ tracks: [{ vst3: 'Instrum-piano-grand', events: [{ note: 60, duration: 1 }] }] }); console.log('NO_ERROR'); }\n` +
        `catch (e) { console.log('ERROR: ' + e.message); }\n`,
    );
    const res = spawnSync(process.execPath, [lib], { cwd: work, encoding: 'utf8' });
    expect(res.stdout).toMatch(/ERROR: Track 0 uses the VST3 plugin "Instrum-piano-grand"/);
    expect(res.stdout).toMatch(/instrum-host/);
  });
});
