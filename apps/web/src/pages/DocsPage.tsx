import type { ReactNode } from 'react';
import { CodeBlock, CommandBox } from '../components/CodeBlock';
import { Icon } from '../components/Icon';
import { listEnvironments } from '../lib/instrum';
import { GITHUB_URL } from '../lib/links';

const TOC = [
  { id: 'quickstart', label: 'Quick start' },
  { id: 'cli', label: 'CLI reference' },
  { id: 'song-format', label: 'Song format' },
  { id: 'library', label: 'Library & API' },
  { id: 'environments', label: 'Environments' },
  { id: 'skills', label: 'Agent skills' },
  { id: 'development', label: 'Development' },
];

const QUICK_CLI = `# 1. Explore the instrument library
npx -y instrum list
npx -y instrum inspect piano-grand

# 2. Hear a built-in demo
npx -y instrum demo piano-grand -o piano.wav

# 3. Scaffold a starter song and render your own
npx -y instrum init my-song --instrument rhodes
npx -y instrum render my-song.json -o song.wav --stats`;

const SONG_EXAMPLE = `{
  "title": "First light",
  "bpm": 90,
  "environment": { "id": "hall", "params": { "mix": 0.32 } },
  "tracks": [
    {
      "instrument": "piano-grand",
      "params": { "brightness": 0.45 },
      "events": [
        { "note": "C3", "at": 0, "duration": 4, "velocity": 0.55, "articulation": "pedal" },
        { "note": "G3", "at": 0, "duration": 4, "velocity": 0.5, "articulation": "pedal" },
        { "note": "E4", "at": 1, "duration": 2, "velocity": 0.65 }
      ]
    },
    {
      "instrument": "violin",
      "gain": 0.8,
      "pan": -0.15,
      "events": [
        { "note": "G4", "at": 2, "duration": 2, "velocity": 0.7, "articulation": "legato" },
        { "note": "A4", "at": 4, "duration": 2, "velocity": 0.76, "articulation": "arco" }
      ]
    }
  ]
}`;

const LIBRARY_CODE = `import { encodeWav, renderComposition, type Composition } from '@instrum/core';
import '@instrum/instruments'; // registers every instrument

const song: Composition = {
  bpm: 90,
  environment: 'hall',
  tracks: [
    {
      instrument: 'piano-grand',
      params: { brightness: 0.45 },
      events: [
        { note: 'C3', at: 0, duration: 4, velocity: 0.55, articulation: 'pedal' },
        { note: 'G3', at: 0, duration: 4, velocity: 0.5, articulation: 'pedal' },
        { note: 'E4', at: 1, duration: 2, velocity: 0.65 },
      ],
    },
  ],
};

const audio = renderComposition(song, { sampleRate: 48000 });
// audio: { left, right, sampleRate, duration, peak, channels: 2 }
const wavBytes = encodeWav(audio, { bitDepth: 16 });`;

const NODE_CODE = `import { renderToWavFile } from '@instrum/core/node';
import '@instrum/instruments';

const audio = renderToWavFile('song.wav', song, { sampleRate: 48000 }, { bitDepth: 24 });
console.log(\`Wrote song.wav — \${audio.duration.toFixed(1)}s, peak \${audio.peak.toFixed(3)}\`);`;

const RENDER_FLAGS: Array<[string, string, string]> = [
  ['-o, --out <file>', 'Output WAV path. Use - to stream WAV bytes to stdout.', 'song.wav'],
  ['--env <id>', 'Override the song environment (dry disables it).', '--env cathedral'],
  ['--bpm <n>', 'Override the tempo in beats per minute.', '--bpm 96'],
  ['--sample-rate <hz>', 'Output sample rate, 8000–192000.', '--sample-rate 44100'],
  ['--bit-depth <bits>', 'WAV encoding: 16 / 24-bit PCM or 32-bit float.', '--bit-depth 24'],
  ['--no-normalize', 'Skip peak normalization; keep raw levels.', '--no-normalize'],
  ['--master-gain <g>', 'Linear master gain applied before normalization.', '--master-gain 0.8'],
  ['--tail <seconds>', 'Extra silence after the last voice + environment tail (default 0.25).', '--tail 1'],
  ['--seed <seed>', 'Seed for all deterministic randomness (number or text).', '--seed take-2'],
  ['--stats', 'Print a JSON stats summary after rendering.', '--stats'],
  ['-q, --quiet', 'Suppress the human-readable summary.', '--quiet'],
];

const CLI_COMMANDS: Array<[string, string]> = [
  ['instrum list [--family f] [--search q] [--json]', 'List instruments grouped by family, or as machine-readable JSON for agents.'],
  ['instrum inspect <id> [--json]', 'Show one instrument: variables with ranges, movements, demos, tags.'],
  ['instrum envs [--json]', 'List spaces and their variables.'],
  ['instrum render <song.json | -> [flags]', 'Render a composition to WAV. Reads stdin with -.'],
  ['instrum demo <id> [--index n | --name text]', 'Render a built-in demo pattern of an instrument.'],
  ['instrum play <song.json>', 'Render and play through the system audio player (afplay / paplay / aplay / ffplay / PowerShell).'],
  ['instrum init [name] [--instrument id] [--ts]', 'Create a starter song from an instrument demo (JSON or runnable TypeScript).'],
  ['instrum skills [list | show <name> | install --dir <dir>]', 'Browse bundled agent skills, print one, or install them into a project.'],
];

const FIELD_ROWS: Array<[string, string]> = [
  ['bpm', 'Tempo. `at` and `duration` are in beats: seconds = beats × 60 / bpm. Default 120.'],
  ['a4', 'Tuning reference in Hz. Default 440.'],
  ['environment', 'A space id like "hall", or `{ "id": "hall", "params": { "mix": 0.4 } }`. Defaults to dry.'],
  ['tracks[].instrument', 'Required instrument id from `instrum list`.'],
  ['tracks[].events', 'Notes for this track. Alias accepted: `notes`.'],
  ['tracks[].params', 'Variable overrides for the whole track (keys from `instrum inspect`).'],
  ['tracks[].gain / pan', 'Linear gain (default 1) and stereo position −1…1 (default 0).'],
  ['event.note', 'Note name ("C4", "F#3", "Bb2") or MIDI number (60 = C4). Required.'],
  ['event.at / duration', 'Start and gate length in beats (defaults 0 and 1).'],
  ['event.velocity', '0..1 (default 0.8). Shapes loudness and, for good instruments, timbre.'],
  ['event.articulation', 'Movement id from the instrument. Falls back to the track, then the instrument default.'],
  ['event.params', 'Per-note variable overrides — highest priority.'],
  ['event.pan / gain', 'Per-note stereo position and linear gain.'],
  ['event.bend / detune', 'Pitch offset in semitones / fine offset in cents for the whole note.'],
];

function H({ id, kicker, children }: { id: string; kicker: string; children: ReactNode }) {
  return (
    <div className="docs-h" id={id}>
      <p className="eyebrow">{kicker}</p>
      <h2 className="docs-h-title">{children}</h2>
    </div>
  );
}

export function DocsPage() {
  const envs = listEnvironments();
  const scrollTo = (id: string): void => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <main className="docs-page">
      <section className="page-hero page-hero-small">
        <div className="hero-glow hero-glow-a" aria-hidden="true" />
        <div className="container">
          <p className="eyebrow fade-up">
            <i className="live-dot" /> <span className="eyebrow-text">documentation</span>
          </p>
          <h1 className="page-title fade-up">
            Everything is a <em>JSON file</em> away from sound.
          </h1>
          <p className="page-lede fade-up">
            Instrum is a CLI, a TypeScript library and an agent skill kit built on one deterministic engine. Here is
            everything you need to make music with it — usually in under a minute.
          </p>
        </div>
      </section>

      <div className="container docs-layout">
        <aside className="docs-toc" aria-label="On this page">
          <p className="mono docs-toc-title">On this page</p>
          {TOC.map((item, i) => (
            <button key={item.id} type="button" className="docs-toc-link" onClick={() => scrollTo(item.id)}>
              <span className="mono">{String(i + 1).padStart(2, '0')}</span> {item.label}
            </button>
          ))}
          <a className="docs-toc-link docs-toc-ext" href={GITHUB_URL} target="_blank" rel="noreferrer">
            <span className="mono">↗</span> Source on GitHub
          </a>
        </aside>

        <div className="docs-content">
          {/* ------------------------------------------------------ Quick start */}
          <section className="docs-section">
            <H id="quickstart" kicker="01 · quick start">
              From zero to a WAV in three commands
            </H>
            <p>
              You need <strong>Node.js 20 or newer</strong>. Nothing else — no native modules, no sample packs, no
              account. <code>npx -y instrum</code> downloads and runs the CLI on demand.
            </p>
            <CodeBlock title="terminal" code={QUICK_CLI} scroll={false} />
            <div className="callout">
              <Icon name="sparkle" size={16} />
              <p>
                Want your AI agent to do all of this? Install the skills with{' '}
                <code>npx -y instrum skills install</code> — see{' '}
                <button type="button" className="inline-link" onClick={() => scrollTo('skills')}>
                  Agent skills
                </button>{' '}
                below or the{' '}
                <a className="inline-link" href="#/agents">
                  Agent kit page
                </a>
                .
              </p>
            </div>
            <h3>Installing the packages</h3>
            <CodeBlock
              title="terminal"
              code={`# CLI only (or just use npx)
npm install -g instrum

# Use the engine from TypeScript / JavaScript
npm install @instrum/core @instrum/instruments`}
              scroll={false}
            />
          </section>

          {/* ---------------------------------------------------- CLI reference */}
          <section className="docs-section">
            <H id="cli" kicker="02 · cli reference">
              Commands and flags
            </H>
            <div className="table-wrap">
              <table className="docs-table">
                <thead>
                  <tr>
                    <th>Command</th>
                    <th>What it does</th>
                  </tr>
                </thead>
                <tbody>
                  {CLI_COMMANDS.map(([cmd, desc]) => (
                    <tr key={cmd}>
                      <td>
                        <code>{cmd}</code>
                      </td>
                      <td>{desc}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <h3>Render, demo and play flags</h3>
            <div className="table-wrap">
              <table className="docs-table">
                <thead>
                  <tr>
                    <th>Flag</th>
                    <th>Effect</th>
                    <th>Example</th>
                  </tr>
                </thead>
                <tbody>
                  {RENDER_FLAGS.map(([flag, effect, example]) => (
                    <tr key={flag}>
                      <td>
                        <code>{flag}</code>
                      </td>
                      <td>{effect}</td>
                      <td>
                        <code>{example}</code>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p>
              Songs can also be piped in through stdin (<code>instrum render - -o out.wav</code>), and{' '}
              <code>-o -</code> streams WAV bytes to stdout while stats/logs go to stderr — handy for agents and
              pipelines. On failure the CLI prints a single <code>Error: …</code> line to stderr and exits with code
              1.
            </p>
            <CodeBlock
              title="examples"
              code={`# Render at 24-bit / 44.1 kHz in a cathedral, with machine-readable stats
npx -y instrum render song.json -o song.wav --bit-depth 24 --sample-rate 44100 \\
  --env cathedral --stats --quiet

# Hear a library demo right now
npx -y instrum demo rhodes -o rhodes.wav

# Start from an instrument's demo as a runnable TypeScript script
npx -y instrum init my-track --instrument violin --ts
npx tsx my-track.ts   # needs: npm i @instrum/core @instrum/instruments tsx`}
              scroll={false}
            />
          </section>

          {/* ------------------------------------------------------ Song format */}
          <section className="docs-section">
            <H id="song-format" kicker="03 · song format">
              Compositions are plain JSON
            </H>
            <p>
              A song is a list of tracks; each track names an instrument and lists note events. Everything is in{' '}
              <strong>beats</strong> at the song&apos;s <code>bpm</code>, so tempo changes don&apos;t require rewriting
              notes. The single-instrument shorthand{' '}
              <code>{`{ instrument, bpm, environment, events }`}</code> is accepted too, and <code>notes</code> works
              as an alias for <code>events</code>.
            </p>
            <CodeBlock title="song.json" code={SONG_EXAMPLE} scroll={false} />
            <div className="table-wrap">
              <table className="docs-table">
                <thead>
                  <tr>
                    <th>Field</th>
                    <th>Meaning</th>
                  </tr>
                </thead>
                <tbody>
                  {FIELD_ROWS.map(([field, desc]) => (
                    <tr key={field}>
                      <td>
                        <code>{field}</code>
                      </td>
                      <td>{desc}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="callout">
              <Icon name="wave" size={16} />
              <p>
                <strong>Discover, don&apos;t guess.</strong> Valid ids for <code>articulation</code> and variable keys
                for <code>params</code> come from <code>instrum inspect &lt;id&gt; --json</code>. Unknown names fail
                with an error listing the valid options. The same applies to <code>environment</code> ids from{' '}
                <code>instrum envs --json</code>.
              </p>
            </div>
            <p>
              Rendering normalizes the final mix to about <strong>−1 dBFS</strong> by default (disable with{' '}
              <code>--no-normalize</code>) and trims trailing near-silence (−80 dB below the peak). Reverb tails are
              included automatically: each environment declares how many seconds it needs beyond the last note.
            </p>
          </section>

          {/* ----------------------------------------------------------- Library */}
          <section className="docs-section">
            <H id="library" kicker="04 · library & api">
              Use the engine from TypeScript
            </H>
            <p>
              <code>@instrum/core</code> is runtime-agnostic (browser and Node): it holds the DSP toolkit, the
              composition renderer, environments and the WAV encoder. <code>@instrum/instruments</code> registers the
              instrument library when imported. Rendering is synchronous and deterministic.
            </p>
            <CodeBlock title="compose.ts" code={LIBRARY_CODE} scroll={false} />
            <h3>Writing files in Node</h3>
            <CodeBlock title="write.ts" code={NODE_CODE} scroll={false} />
            <div className="table-wrap">
              <table className="docs-table">
                <thead>
                  <tr>
                    <th>Export</th>
                    <th>Purpose</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td><code>renderComposition(song, options?)</code></td>
                    <td>Renders a composition or score to <code>{`{ left, right, sampleRate, duration, peak, channels }`}</code>.</td>
                  </tr>
                  <tr>
                    <td><code>encodeWav(audio, { `{ bitDepth, dither }` })</code></td>
                    <td>Encodes stereo audio to a WAV <code>Uint8Array</code> (16/24-bit PCM, 32-bit float).</td>
                  </tr>
                  <tr>
                    <td><code>@instrum/core/node</code></td>
                    <td><code>writeWavFile(path, audio)</code> and <code>renderToWavFile(path, song, renderOptions, wavOptions)</code>.</td>
                  </tr>
                  <tr>
                    <td><code>listInstruments() / getInstrument(id)</code></td>
                    <td>Browse the registry and read definitions (params, articulations, demos).</td>
                  </tr>
                  <tr>
                    <td><code>listEnvironments() / getEnvironment(id)</code></td>
                    <td>Browse spaces and their variables.</td>
                  </tr>
                  <tr>
                    <td><code>analyzeAudio(audio)</code></td>
                    <td>Peak, RMS, crest factor, DC offset and non-finite sample count.</td>
                  </tr>
                  <tr>
                    <td><code>defineInstrument(def) / defineEnvironment(def)</code></td>
                    <td>Register your own instruments and spaces — see the instrument-dev skill.</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p>
              Core also exports the entire DSP toolkit used by the instruments: <code>ModalSynth</code>,{' '}
              <code>karplusStrong</code>, polyBLEP oscillators, <code>SVF</code>/<code>Biquad</code> filters,{' '}
              <code>DelayLine</code>, noise colours, envelopes, reverb and buffer effects. Full API docs live in{' '}
              <code>packages/core/README.md</code> and <code>packages/instruments/AUTHORING.md</code> in the source
              repository.
            </p>
          </section>

          {/* ------------------------------------------------------ Environments */}
          <section className="docs-section">
            <H id="environments" kicker="05 · environments">
              Fourteen spaces, one shared mix
            </H>
            <p>
              An environment is applied once to the finished stereo mix. Each one is built from algorithmic reverb,
              filter, echo, chorus or tape processing — no impulse responses. Every non-dry space exposes the same
              three variables: <code>mix</code> (wet amount, 0–1 — the dry signal stays full), <code>size</code>{' '}
              (scales decay and time-based effects, 0.4–2.5) and <code>tone</code> (dark → bright, 0–1). Per-song
              overrides go in <code>environment.params</code>.
            </p>
            <div className="table-wrap">
              <table className="docs-table">
                <thead>
                  <tr>
                    <th>Id</th>
                    <th>Name</th>
                    <th>Tail</th>
                    <th>Character</th>
                  </tr>
                </thead>
                <tbody>
                  {envs.map((env) => (
                    <tr key={env.id}>
                      <td>
                        <code>{env.id}</code>
                      </td>
                      <td>{env.name}</td>
                      <td className="mono">{env.tail ? `+${env.tail}s` : '—'}</td>
                      <td>{env.description}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <CodeBlock
              title="environment overrides"
              code={`{ "environment": { "id": "hall", "params": { "mix": 0.38, "size": 1.3, "tone": 0.55 } } }

# or from the CLI
npx -y instrum render song.json -o song.wav --env cave`}
              scroll={false}
            />
          </section>

          {/* ------------------------------------------------------------- Skills */}
          <section className="docs-section">
            <H id="skills" kicker="06 · agent skills">
              Teach your agent to play
            </H>
            <p>
              Skills are plain <code>SKILL.md</code> files bundled inside the CLI. Install them into your project&apos;s
              agent folder, restart the agent session and ask for music in plain language.
            </p>
            <CodeBlock
              title="terminal"
              code={`# Generic / Codex / other agents (default: .agents/skills)
npx -y instrum skills install

# Claude Code (project skills)
npx -y instrum skills install --dir .claude/skills

# opencode
npx -y instrum skills install --dir .opencode/skills

# See what is bundled, or print one skill
npx -y instrum skills
npx -y instrum skills show instrum-music`}
              scroll={false}
            />
            <p>
              The bundle contains four skills: <code>instrum-music</code> (the core compose → render → iterate loop),{' '}
              <code>instrum-compose</code> (arrangement, mixing and genre recipes), <code>instrum-sound-design</code>{' '}
              (turning mood words into variables and movements) and <code>instrum-instrument-dev</code> (building new
              instruments inside the repository). Read them, copy prompts and get setup help on the{' '}
              <a className="inline-link" href="#/agents">
                Agent kit page
              </a>
              .
            </p>
            <CodeBlock
              title="a minimal agent loop"
              code={`npx -y instrum list --json                 # what can I play?
npx -y instrum inspect rhodes --json       # its variables, movements, demos
# ... write song.json ...
npx -y instrum render song.json -o song.wav --stats
# ... read the JSON stats, adjust, render again ...`}
              scroll={false}
            />
          </section>

          {/* --------------------------------------------------------- Development */}
          <section className="docs-section">
            <H id="development" kicker="07 · development">
              Inside the monorepo
            </H>
            <p>
              Instrum is a pnpm workspace: <code>@instrum/core</code> (engine + DSP + environments),{' '}
              <code>@instrum/instruments</code> (the instrument library), <code>instrum</code> (the CLI) and{' '}
              <code>@instrum/web</code> (this website and studio). Everything is TypeScript, built with tsup and Vite
              and tested with vitest.
            </p>
            <CodeBlock
              title="terminal"
              code={`pnpm install
pnpm build                                    # core, instruments, CLI and this site
pnpm test                                     # core + instrument quality + CLI tests
pnpm dev                                      # website dev server

pnpm --filter @instrum/core test              # engine & DSP tests
pnpm --filter @instrum/core build             # rebuild core after changing it
pnpm --filter @instrum/instruments verify     # render every instrument, movement, demo, variable
pnpm --filter @instrum/instruments verify src/families/keys.ts --quick`}
              scroll={false}
            />
            <div className="callout">
              <Icon name="sparkle" size={16} />
              <p>
                Adding an instrument? Read <code>packages/instruments/AUTHORING.md</code> and the{' '}
                <code>instrum-instrument-dev</code> skill. New instruments need a definition (variables, movements,
                demos, <code>render(ctx)</code>), a line in a family barrel and a passing{' '}
                <code>verify</code> run.
              </p>
            </div>
            <div className="docs-cta-row">
              <a href="#/studio" className="btn btn-primary">
                Open the studio <Icon name="arrow" size={16} />
              </a>
              <a href="#/agents" className="btn btn-ghost">
                Explore the agent kit
              </a>
              <a href={GITHUB_URL} target="_blank" rel="noreferrer" className="btn btn-ghost">
                <Icon name="github" size={16} /> GitHub
              </a>
            </div>
            <CommandBox command="npx -y instrum demo piano-grand" className="docs-bottom-command" />
          </section>
        </div>
      </div>
    </main>
  );
}
