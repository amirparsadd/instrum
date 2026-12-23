import { useState } from 'react';
import { CodeBlock, CommandBox } from '../components/CodeBlock';
import { CopyButton, Icon } from '../components/Icon';
import { GITHUB_URL } from '../lib/links';
import { SKILLS } from '../lib/skillData';

const TARGETS = [
  { id: 'agents', label: 'Codex & other agents', dir: '.agents/skills', note: 'The open skills folder. Works for Codex, opencode and any agent that reads .agents/skills.' },
  { id: 'claude', label: 'Claude Code', dir: '.claude/skills', note: 'Project-level Claude Code skills. Use ~/.claude/skills to install them for every project.' },
  { id: 'opencode', label: 'opencode', dir: '.opencode/skills', note: 'Project-level opencode skills. Use ~/.config/opencode/skills for a global install.' },
];

const PROMPTS: Array<{ title: string; tag: string; prompt: string }> = [
  {
    title: 'Lo-fi study beat',
    tag: 'lo-fi · 30 s',
    prompt:
      'Use the instrum-music skill to make a 30-second lo-fi hip-hop beat at 82 bpm with rhodes chords, a warm bass, swung drums and the lofi space. Render it to lofi-study.wav and save the composition as song.json. Keep it loop-friendly.',
  },
  {
    title: 'Cinematic reveal',
    tag: 'orchestral · 25 s',
    prompt:
      'Compose a 25-second cinematic build: start with a solo cello, bring in string-ensemble swells, french-horn, timpani and choir, and peak in a big hall. Render to reveal.wav and save the composition.',
  },
  {
    title: 'Game overworld loop',
    tag: 'chiptune · 16 bars',
    prompt:
      'Make a seamless 16-bar chiptune overworld theme at 132 bpm using chip-synth for the lead and arpeggios, a triangle bass, and a soft drum-808 backbeat. Keep the loop point clean and render it to game-loop.wav.',
  },
  {
    title: 'Smoky jazz trio',
    tag: 'jazz · 45 s',
    prompt:
      'Make a 45-second smoky jazz trio piece: piano-grand comping, walking bass-electric, swing ride on drum-kit, and a saxophone melody that uses subtone, a growl and a fall at the end. Render to midnight-trio.wav.',
  },
  {
    title: 'Ambient sleep bed',
    tag: 'ambient · 60 s',
    prompt:
      'Create a 60-second ambient bed for meditation using pad-ambient, choir oohs, handpan and singing-bowl in the ethereal space. No drums, no busy melodies. Render to drift.wav.',
  },
  {
    title: 'Design a felt piano',
    tag: 'sound design',
    prompt:
      'Use the instrum-sound-design skill to design a warm, close felt-piano sound on piano-grand — low brightness, soft hammer, gentle room — then play a slow 8-bar melody with the pedal held. Render felt-piano.wav and tell me which variables you changed and why.',
  },
];

const AGENTS_MD_SNIPPET = `## Music & audio

- Use the \`instrum-music\` skill for any music or audio generation task.
- Discover before composing: \`npx -y instrum list --json\` and
  \`npx -y instrum inspect <instrument-id> --json\`.
- Never invent instrument ids, articulation ids or variable keys.
- Save songs as JSON next to the rendered WAV and keep them in sync.
- Render with \`npx -y instrum render song.json -o song.wav --stats\`
  and check duration, peak and RMS in the stats before delivering.`;

const AGENT_LOOP_CODE = `// Drive Instrum from your own agent tool loop (Node 20+)
import { execFileSync } from 'node:child_process';

// 1. Machine-readable catalogue + instrument docs (no parsing of prose needed)
const list = JSON.parse(execFileSync('npx', ['-y', 'instrum', 'list', '--json'], { encoding: 'utf8' }));
const rhodes = JSON.parse(
  execFileSync('npx', ['-y', 'instrum', 'inspect', 'rhodes', '--json'], { encoding: 'utf8' }),
);
// rhodes.params -> [{ key, min, max, default, ... }]
// rhodes.articulations -> [{ id, label, description }]
// rhodes.demos -> ready-made note patterns to learn from

// 2. Your agent writes song.json (see instrum-music skill for the format),
//    then renders and reads the structured stats:
const stats = JSON.parse(
  execFileSync(
    'npx',
    ['-y', 'instrum', 'render', 'song.json', '-o', 'song.wav', '--stats', '--quiet'],
    { encoding: 'utf8' },
  ),
);
if (stats.nonFinite > 0 || stats.silent) throw new Error('Render was broken: ' + JSON.stringify(stats));

// 3. Or skip the CLI entirely and call the engine in-process:
//    npm install @instrum/core @instrum/instruments
//    renderComposition(song) -> { left, right, sampleRate, duration, peak }`;

const SKILL_ICONS: Record<string, 'wave' | 'keys' | 'electronic' | 'sparkle'> = {
  'instrum-music': 'wave',
  'instrum-compose': 'keys',
  'instrum-sound-design': 'electronic',
  'instrum-instrument-dev': 'sparkle',
};

export function AgentsPage() {
  const [target, setTarget] = useState(TARGETS[0]!);
  const [openSkill, setOpenSkill] = useState<string | null>(null);
  const installCommand = `npx -y instrum skills install --dir ${target.dir}`;

  return (
    <main className="agents-page">
      <section className="page-hero">
        <div className="hero-glow hero-glow-a" aria-hidden="true" />
        <div className="container">
          <p className="eyebrow fade-up">
            <i className="live-dot" /> <span className="eyebrow-text">agent kit · skills · cli · library</span>
          </p>
          <h1 className="page-title fade-up">
            Your agent can&apos;t play guitar.
            <br />
            <em>Now it can.</em>
          </h1>
          <p className="page-lede fade-up">
            Instrum ships as a set of agent skills — plain Markdown guides that teach any coding agent to discover
            instruments, write a score, render a WAV and read the stats back. No API keys, no MCP config, no samples.
            One command, restart, ask.
          </p>
        </div>
      </section>

      <section className="section section-tight">
        <div className="container">
          <div className="install-grid">
            <div className="install-panel">
              <p className="step-kicker mono">Step 01 — install the skills</p>
              <h2 className="install-title">Pick your agent</h2>
              <div className="target-tabs" role="tablist" aria-label="Agent target">
                {TARGETS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={target.id === t.id}
                    className={`target-tab ${target.id === t.id ? 'is-active' : ''}`}
                    onClick={() => setTarget(t)}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              <CommandBox command={installCommand} className="install-command" />
              <p className="install-note">{target.note}</p>
              <p className="install-alt mono">
                installs <code>instrum-music</code>, <code>instrum-compose</code>, <code>instrum-sound-design</code> and{' '}
                <code>instrum-instrument-dev</code> · requires Node 20+
              </p>
            </div>

            <div className="install-panel install-panel-steps">
              <p className="step-kicker mono">Step 02 — restart, then ask</p>
              <h2 className="install-title">Three steps to a WAV</h2>
              <ol className="mini-steps">
                <li>
                  <span className="mini-step-num mono">1</span>
                  <div>
                    <strong>Restart your agent session</strong>
                    <p>Skills are discovered at startup. In Claude Code, opencode or Codex the four Instrum skills will appear automatically.</p>
                  </div>
                </li>
                <li>
                  <span className="mini-step-num mono">2</span>
                  <div>
                    <strong>Ask in plain language</strong>
                    <p>The agent loads <code>instrum-music</code>, runs <code>npx -y instrum</code> to discover instruments and variables, then writes <code>song.json</code>.</p>
                  </div>
                </li>
                <li>
                  <span className="mini-step-num mono">3</span>
                  <div>
                    <strong>Get a WAV and the score</strong>
                    <p>It renders <code>song.wav</code>, reads the structured stats and iterates on the arrangement until it&apos;s happy.</p>
                  </div>
                </li>
              </ol>
              <div className="try-prompt">
                <span className="mono try-label">try saying</span>
                <p>&ldquo;Make me a 20-second lo-fi beat with rhodes and drum-kit in a dusty tape space. Render it to lofi-beat.wav.&rdquo;</p>
                <CopyButton
                  text="Use the instrum-music skill to make me a 20-second lo-fi beat with rhodes and drum-kit in a dusty tape (lofi) space. Render it to lofi-beat.wav and save the composition as song.json."
                  label="Copy prompt"
                  className="copy-btn"
                />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ---------------------------------------------------------- Skills deep dive */}
      <section className="section">
        <div className="container">
          <div className="section-head">
            <p className="eyebrow">
              <span className="eyebrow-index">01</span> what gets installed
            </p>
            <h2 className="section-title">
              Four skills. <em>One creative loop.</em>
            </h2>
            <p className="section-lede">
              They are ordinary <code>SKILL.md</code> files — readable, editable, versioned with the CLI. Expand any
              card to read the exact instructions your agent will load.
            </p>
          </div>
          <div className="skill-list">
            {SKILLS.map((skill, i) => {
              const open = openSkill === skill.name;
              return (
                <article key={skill.name} className={`skill-detail ${open ? 'is-open' : ''}`}>
                  <div className="skill-detail-head">
                    <span className="skill-detail-index mono">{String(i + 1).padStart(2, '0')}</span>
                    <span className="skill-detail-icon">
                      <Icon name={SKILL_ICONS[skill.name] ?? 'sparkle'} size={20} />
                    </span>
                    <div className="skill-detail-titles">
                      <div className="skill-detail-name-row">
                        <h3 className="skill-detail-title">{skill.title}</h3>
                        <code className="skill-name">{skill.name}</code>
                      </div>
                      <p className="skill-detail-tagline">{skill.tagline}</p>
                    </div>
                    <div className="skill-detail-actions">
                      <CopyButton text={skill.raw} label="Copy SKILL.md" className="copy-btn copy-btn-ghost" />
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        aria-expanded={open}
                        onClick={() => setOpenSkill(open ? null : skill.name)}
                      >
                        {open ? 'Hide' : 'Read'}
                        <Icon name="chevron" size={14} className={open ? 'chevron-open' : ''} />
                      </button>
                    </div>
                  </div>
                  <p className="skill-detail-desc">{skill.description}</p>
                  {open && (
                    <div className="skill-detail-body">
                      <pre className="skill-raw">
                        <code>{skill.raw}</code>
                      </pre>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </div>
      </section>

      {/* -------------------------------------------------------------- Prompts */}
      <section className="section section-tight">
        <div className="container">
          <div className="section-head">
            <p className="eyebrow">
              <span className="eyebrow-index">02</span> prompt library
            </p>
            <h2 className="section-title">
              Things to <em>ask for.</em>
            </h2>
            <p className="section-lede">
              Paste one of these into your agent after installing the skills. Swap instruments, tempos and durations
              freely — the agent will look up the rest.
            </p>
          </div>
          <div className="prompt-grid">
            {PROMPTS.map((item) => (
              <article className="prompt-card" key={item.title}>
                <div className="prompt-card-head">
                  <h3>{item.title}</h3>
                  <span className="prompt-tag mono">{item.tag}</span>
                </div>
                <p className="prompt-text">{item.prompt}</p>
                <CopyButton text={item.prompt} label="Copy prompt" className="copy-btn copy-btn-ghost" />
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* --------------------------------------------------------- Integration */}
      <section className="section">
        <div className="container">
          <div className="section-head">
            <p className="eyebrow">
              <span className="eyebrow-index">03</span> make it permanent
            </p>
            <h2 className="section-title">
              Add it to your <em>AGENTS.md.</em>
            </h2>
            <p className="section-lede">
              Skills tell the agent how to compose. A few lines in your project instructions make sure it reaches for
              Instrum every time a task needs original audio.
            </p>
          </div>
          <div className="integration-grid">
            <CodeBlock title="AGENTS.md · CLAUDE.md · .cursorrules" code={AGENTS_MD_SNIPPET} scroll={false} />
            <div className="integration-side">
              <h3>Why agents work well with Instrum</h3>
              <ul className="check-list">
                <li>
                  <Icon name="check" size={16} /> <span><strong>Machine-readable everything.</strong> <code>list --json</code> and <code>inspect --json</code> expose every instrument, variable, movement and demo.</span>
                </li>
                <li>
                  <Icon name="check" size={16} /> <span><strong>Strict, helpful validation.</strong> Unknown ids and variables fail with a list of valid options instead of silently rendering wrong notes.</span>
                </li>
                <li>
                  <Icon name="check" size={16} /> <span><strong>Deterministic and fast.</strong> Same score, same WAV — renders take hundreds of milliseconds, so iteration is cheap.</span>
                </li>
                <li>
                  <Icon name="check" size={16} /> <span><strong>Measurable output.</strong> <code>--stats</code> returns duration, peak, RMS, crest and more as JSON for self-checking.</span>
                </li>
                <li>
                  <Icon name="check" size={16} /> <span><strong>No keys or network.</strong> Everything runs locally in Node or the browser.</span>
                </li>
              </ul>
              <a href="#/docs" className="text-link">
                Read the full documentation <Icon name="arrow" size={14} />
              </a>
            </div>
          </div>
        </div>
      </section>

      <section className="section section-tight">
        <div className="container">
          <div className="section-head">
            <p className="eyebrow">
              <span className="eyebrow-index">04</span> build your own loop
            </p>
            <h2 className="section-title">
              For tool builders and <em>curious agents.</em>
            </h2>
            <p className="section-lede">
              Everything the skills do is just the CLI and a JSON format. If you&apos;re wiring Instrum into your own
              agent framework, script or MCP server, call the same commands or import the engine directly.
            </p>
          </div>
          <div className="build-loop-grid">
            <CodeBlock title="agent-loop.ts" code={AGENT_LOOP_CODE} scroll={false} />
            <div className="build-loop-side">
              <h3>Useful commands for agent loops</h3>
              <div className="table-wrap">
                <table className="docs-table">
                  <thead>
                    <tr>
                      <th>Command</th>
                      <th>Returns</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td><code>instrum list --json</code></td>
                      <td>Every instrument with family, articulations, variables, demos</td>
                    </tr>
                    <tr>
                      <td><code>instrum inspect &lt;id&gt; --json</code></td>
                      <td>Full definition: variables with ranges, movements, demo patterns</td>
                    </tr>
                    <tr>
                      <td><code>instrum envs --json</code></td>
                      <td>Spaces with params, defaults and tail lengths</td>
                    </tr>
                    <tr>
                      <td><code>instrum render song.json -o out.wav --stats</code></td>
                      <td>WAV file + JSON stats on stdout</td>
                    </tr>
                    <tr>
                      <td><code>instrum skills show instrum-music</code></td>
                      <td>The skill text, for injection into a system prompt</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p className="build-loop-note">
                Errors exit with code <code>1</code> and print a single-line reason on stderr — easy to feed back to
                the model.
              </p>
            </div>
          </div>
        </div>
      </section>

      <section className="cta-band">
        <div className="container cta-band-inner">
          <div>
            <h2 className="cta-band-title">
              Not sure what to ask? <em>Play first.</em>
            </h2>
            <p className="cta-band-text">
              Open the studio, tweak an instrument and copy the agent prompt it writes for you.
            </p>
          </div>
          <div className="cta-band-actions">
            <a href="#/studio" className="btn btn-primary btn-lg">
              Open the studio <Icon name="arrow" size={17} />
            </a>
            <a href={GITHUB_URL} target="_blank" rel="noreferrer" className="btn btn-ghost btn-lg">
              <Icon name="github" size={17} /> GitHub
            </a>
          </div>
        </div>
      </section>
    </main>
  );
}
