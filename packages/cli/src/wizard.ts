import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { arrange, moods, styles, type Brief } from './compose';

export function catalog() {
  return {
    moods,
    styles: Object.entries(styles).map(([style, s]) => ({ style, bpm: s.bpm, mood: s.mood, instruments: s.band })),
  };
}

// Keep prompts off stdout. Using the line iterator also supports piped answers.
export async function wizard() {
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: !!process.stdin.isTTY });
  const lines = rl[Symbol.asyncIterator]();
  const ask = async (label: string, fallback: string) => {
    process.stderr.write(label + ' [' + fallback + '] › ');
    const { value, done } = await lines.next();
    if (done) throw new Error('Wizard cancelled. For unattended use, run instrum make.');
    return value.trim() || fallback;
  };
  async function pick(label: string, choices: readonly string[], fallback: string) {
    console.error('\n' + label + '\n' + choices.map((s, i) => i + 1 + ') ' + s).join('   '));
    while (true) {
      const answer = (await ask('Number or name', fallback)).toLowerCase();
      const choice = choices[Number(answer) - 1] ?? answer;
      if (choices.includes(choice)) return choice;
      console.error('Choose one of the listed options.');
    }
  }
  try {
    console.error('Instrum  /  New song\nPress Enter to accept each suggestion.');
    const style = await pick('1   Style', Object.keys(styles), 'lofi');
    const preset = styles[style];
    const mood = await pick('2   Mood', moods, preset.mood);
    const brief: Brief = { style, mood };
    const bpm = arrange(brief).plan.bpm;
    console.error(
      '\n3   Length at ' +
        bpm +
        ' BPM\n' +
        [8, 16, 32].map((n) => n + ' bars ≈ ' + Math.round((n * 240) / bpm) + 's').join('   ')
    );
    do {
      brief.bars = Number(await ask('Bars (4–128)', '16'));
    } while (!Number.isInteger(brief.bars) || brief.bars < 4 || brief.bars > 128);
    console.error('\n4   Instruments\nKeep the band or enter a list like piano, bass, drums.');
    while (true) {
      brief.instruments = await ask('Band', preset.band.join(', '));
      try {
        arrange(brief);
        break;
      } catch (e) {
        console.error((e as Error).message);
      }
    }
    let suggested = style;
    for (let n = 2; existsSync(suggested + '.wav') || existsSync(suggested + '.json'); n++)
      suggested = style + '-' + n;
    while (true) {
      const out = await ask('\nSave as', suggested + '.wav');
      const stem = out.replace(/\.wav$/i, '');
      if (!existsSync(stem + '.json') && !existsSync(/\.wav$/i.test(out) ? out : out + '.wav'))
        return { brief, out };
      console.error('That song already exists. Choose another name.');
    }
  } finally {
    rl.close();
  }
}
