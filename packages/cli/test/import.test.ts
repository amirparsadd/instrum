import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { encodeMidi, note, programChange, tempo, trackName } from '../../imports/test/helpers/midi';

const CLI = fileURLToPath(new URL('../src/index.ts', import.meta.url));
const TSX = import.meta.resolve('tsx');
const FIXTURES = fileURLToPath(new URL('../../imports/test/fixtures/', import.meta.url));

function run(args: string[], cwd: string) {
  const res = spawnSync(process.execPath, ['--import', TSX, CLI, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
    timeout: 60000,
  });
  return { status: res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

let work = '';
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), 'instrum-import-test-'));
});

describe('instrum import', () => {
  it('imports a Guitar Pro file and renders the result', () => {
    const res = run(['import', join(FIXTURES, '001_Funky_Guy.gp5')], work);
    expect(res.status).toBe(0);
    expect(res.stdout).toMatch(/Imported/);
    expect(res.stdout).toMatch(/bass-electric/);
    expect(res.stdout).toMatch(/drum-kit/);
    expect(res.stdout).toMatch(/125 BPM/);

    const out = join(work, '001_Funky_Guy.json');
    expect(existsSync(out)).toBe(true);
    const score = JSON.parse(readFileSync(out, 'utf8')) as {
      bpm: number;
      tracks: Array<{ instrument: string; events: unknown[] }>;
    };
    expect(score.bpm).toBe(125);
    expect(score.tracks.map((t) => t.instrument)).toEqual(['bass-electric', 'drum-kit']);
    expect(score.tracks.reduce((n, t) => n + t.events.length, 0)).toBe(35);

    const render = run(['render', out, '-o', join(work, 'funky.wav'), '--sample-rate', '24000', '--quiet', '--stats'], work);
    expect(render.status).toBe(0);
    const stats = JSON.parse(render.stdout) as { tracks: number; events: number; silent: boolean; nonFinite: number };
    expect(stats).toMatchObject({ tracks: 2, events: 35, silent: false, nonFinite: 0 });
    expect(existsSync(join(work, 'funky.wav'))).toBe(true);
  });

  it('prints a machine-readable summary with --json and refuses to overwrite without --force', () => {
    const target = join(work, 'gp-summary.json');
    const first = run(['import', join(FIXTURES, 'Chords.gp5'), '-o', target, '--json'], work);
    expect(first.status).toBe(0);
    const summary = JSON.parse(first.stdout) as {
      format: string;
      bpm: number;
      timing: string;
      events: number;
      output: string;
      tracks: Array<{ instrument: string; articulation?: string; notes: number }>;
      warnings: string[];
    };
    expect(summary).toMatchObject({ format: 'guitar-pro', bpm: 120, timing: 'beats', events: 78, output: target });
    expect(summary.tracks).toHaveLength(1);
    expect(summary.tracks[0]).toMatchObject({ instrument: 'guitar-acoustic', articulation: 'pick', notes: 78 });
    expect(summary.warnings).toEqual([]);

    const again = run(['import', join(FIXTURES, 'Chords.gp5'), '-o', target], work);
    expect(again.status).toBe(1);
    expect(again.stderr).toMatch(/already exists/);

    const forced = run(['import', join(FIXTURES, 'Chords.gp5'), '-o', target, '--force', '--quiet'], work);
    expect(forced.status).toBe(0);
    expect(forced.stdout.trim()).toBe('');
  });

  it('writes the score to stdout with -o - and the summary to stderr', () => {
    const res = run(['import', join(FIXTURES, 'minimal.musicxml'), '-o', '-'], work);
    expect(res.status).toBe(0);
    const score = JSON.parse(res.stdout) as { title: string; bpm: number; tracks: Array<{ instrument: string }> };
    expect(score.title).toBe('Two Note Etude');
    expect(score.bpm).toBe(90);
    expect(score.tracks[0]!.instrument).toBe('piano-grand');
    expect(res.stderr).toMatch(/Imported/);
    expect(res.stderr).toMatch(/Score JSON written to stdout/);

    const both = run(['import', join(FIXTURES, 'minimal.musicxml'), '-o', '-', '--json'], work);
    expect(both.status).toBe(1);
    expect(both.stderr).toMatch(/not both/);
  });

  it('imports MIDI with tempo changes, drums and a title override', () => {
    const dir = mkdtempSync(join(tmpdir(), 'instrum-import-midi-'));
    const midi = encodeMidi({
      tpq: 480,
      tracks: [
        { events: [trackName(0, 'Keys'), tempo(0, 120), tempo(960, 60), programChange(0, 0, 4), ...note(0, 0, 60, 100, 480), ...note(960, 0, 67, 100, 480)] },
        { events: [trackName(0, 'Drums'), ...note(0, 9, 36, 110, 60), ...note(480, 9, 42, 80, 60)] },
      ],
    });
    writeFileSync(join(dir, 'sketch.mid'), midi);
    const res = run(['import', 'sketch.mid', '--title', 'Nocturne', '--json'], dir);
    expect(res.status).toBe(0);
    const summary = JSON.parse(res.stdout) as {
      format: string;
      title: string;
      timing: string;
      output: string;
      tracks: Array<{ instrument: string; notes: number }>;
      events: number;
      warnings: string[];
    };
    expect(summary).toMatchObject({ format: 'midi', title: 'Nocturne', timing: 'seconds', events: 4 });
    expect(summary.tracks.map((t) => t.instrument)).toEqual(['rhodes', 'drum-kit']);
    expect(summary.output).toBe('sketch.json');
    expect(summary.warnings.join(' ')).toMatch(/Tempo changes/);

    const score = JSON.parse(readFileSync(join(dir, 'sketch.json'), 'utf8')) as {
      title: string;
      tracks: Array<{ events: Array<Record<string, unknown>> }>;
    };
    expect(score.title).toBe('Nocturne');
    expect(score.tracks[0]!.events[1]).toMatchObject({ note: 67, time: 1, durationSec: 1 });

    const rendered = run(['render', 'sketch.json', '-o', 'sketch.wav', '--sample-rate', '24000', '--quiet', '--stats'], dir);
    expect(rendered.status).toBe(0);
    expect(JSON.parse(rendered.stdout)).toMatchObject({ tracks: 2, events: 4, silent: false, nonFinite: 0 });
  });

  it('fails clearly on unsupported and missing files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'instrum-import-bad-'));
    writeFileSync(join(dir, 'notes.txt'), 'hello');
    const unsupported = run(['import', 'notes.txt'], dir);
    expect(unsupported.status).toBe(1);
    expect(unsupported.stderr).toMatch(/Unsupported score format/);
    const missing = run(['import', 'nope.mid'], dir);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toMatch(/Input file not found/);
    const stdin = run(['import', '-'], dir);
    expect(stdin.status).toBe(1);
    expect(stdin.stderr).toMatch(/reads a file/);
    const badDrums = run(['import', join(FIXTURES, 'minimal.musicxml'), '--drums', 'djembe'], dir);
    expect(badDrums.status).toBe(1);
    expect(badDrums.stderr).toMatch(/has no mapped drum kit/);
    expect(badDrums.stderr).toMatch(/drum-kit, drum-808/);
  });
});
