import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CodeBlock, CommandBox } from '../components/CodeBlock';
import { Icon, type IconName } from '../components/Icon';
import { navigate } from '../hooks/useHashRoute';
import { nextPaint, playAudio, type PlaybackHandle } from '../lib/audio';
import { FAMILY_META, FAMILY_ORDER } from '../lib/families';
import {
  getEnvironment,
  getInstrument,
  hasInstrument,
  listEnvironments,
  listInstruments,
  renderComposition,
  type InstrumentDefinition,
  type RenderedAudio,
} from '../lib/instrum';
import { SKILLS } from '../lib/skillData';

const FEATURED_CANDIDATES = [
  'piano-grand',
  'violin',
  'rhodes',
  'cello',
  'drum-kit',
  'synth-lead',
  'guitar-acoustic',
];

function pickFeatured(): InstrumentDefinition[] {
  const picked: InstrumentDefinition[] = [];
  for (const id of FEATURED_CANDIDATES) {
    if (!hasInstrument(id)) continue;
    const def = getInstrument(id);
    if ((def.demos?.length ?? 0) > 0) picked.push(def);
    if (picked.length === 3) break;
  }
  if (picked.length < 3) {
    for (const def of listInstruments()) {
      if (picked.length >= 3) break;
      if (!picked.some((p) => p.id === def.id) && (def.demos?.length ?? 0) > 0) picked.push(def);
    }
  }
  return picked;
}

function envDisplayName(env: unknown): string {
  if (!env) return 'Dry';
  const id =
    typeof env === 'string'
      ? env
      : typeof env === 'object' && 'id' in env
        ? String((env as { id: unknown }).id)
        : 'dry';
  try {
    return getEnvironment(id).name;
  } catch {
    return id;
  }
}

function HeroDeck() {
  const featured = useMemo(pickFeatured, []);
  const [index, setIndex] = useState(0);
  const [status, setStatus] = useState<'idle' | 'rendering' | 'playing'>('idle');
  const [audio, setAudio] = useState<RenderedAudio | null>(null);
  const [renderMs, setRenderMs] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const handleRef = useRef<PlaybackHandle | null>(null);
  const def = featured[index];
  const demo = def?.demos?.[0];

  useEffect(() => () => handleRef.current?.stop(), []);

  const select = (next: number): void => {
    if (next === index) return;
    handleRef.current?.stop();
    handleRef.current = null;
    setStatus('idle');
    setIndex(next);
    setAudio(null);
    setRenderMs(null);
    setError(null);
  };

  const onPlay = async (): Promise<void> => {
    if (!def || !demo) return;
    if (status === 'rendering') return;
    handleRef.current?.stop();
    handleRef.current = null;
    if (status === 'playing') {
      setStatus('idle');
      return;
    }
    setError(null);
    setStatus('rendering');
    await nextPaint();
    try {
      const t0 = performance.now();
      const rendered = renderComposition(
        { instrument: def.id, bpm: demo.bpm ?? 100, environment: demo.environment, events: demo.events },
        { sampleRate: 44100 },
      );
      setRenderMs(performance.now() - t0);
      setAudio(rendered);
      setStatus('playing');
      handleRef.current = playAudio(rendered, undefined, () => {
        handleRef.current = null;
        setStatus('idle');
      });
    } catch (err) {
      setError((err as Error).message);
      setStatus('idle');
    }
  };

  const heights = useMemo(() => {
    const seed = (def?.id ?? 'instrum').split('').reduce((a, c) => a + c.charCodeAt(0), 0);
    return Array.from({ length: 56 }, (_, i) => {
      const v = Math.abs(Math.sin(i * 0.47 + seed) * Math.cos(i * 0.19 + 1.2 + seed * 0.01));
      return 0.16 + 0.8 * v;
    });
  }, [def?.id]);

  if (!def || !demo) return null;

  return (
    <div className="deck">
      <div className="deck-top">
        <span className="live-tag">
          <i className="live-dot" /> live in your browser
        </span>
        <span className="mono deck-count">
          0{index + 1} / 0{featured.length}
        </span>
      </div>

      <div className="deck-tabs" role="tablist" aria-label="Featured instruments">
        {featured.map((f, i) => (
          <button
            key={f.id}
            type="button"
            role="tab"
            aria-selected={i === index}
            className={`deck-tab ${i === index ? 'is-active' : ''}`}
            onClick={() => select(i)}
          >
            {f.name.replace(/^(Concert |Solo |Steel-String )/, '')}
          </button>
        ))}
      </div>

      <div className={`deck-stage ${status === 'playing' ? 'is-playing' : ''}`}>
        <div className="deck-bars" aria-hidden="true">
          {heights.map((h, i) => (
            <span
              key={i}
              style={{
                height: `${Math.round(h * 100)}%`,
                animationDelay: `${(i % 9) * 0.08}s`,
                animationDuration: `${0.55 + (i % 5) * 0.09}s`,
              }}
            />
          ))}
        </div>
        <button
          type="button"
          className="deck-play"
          onClick={() => void onPlay()}
          aria-label={status === 'playing' ? 'Stop demo' : status === 'rendering' ? 'Rendering demo' : 'Play demo'}
        >
          {status === 'rendering' ? (
            <span className="spinner" />
          ) : (
            <Icon name={status === 'playing' ? 'stop' : 'play'} size={26} />
          )}
        </button>
        <div className="deck-fade deck-fade-left" aria-hidden="true" />
        <div className="deck-fade deck-fade-right" aria-hidden="true" />
      </div>

      <div className="deck-info">
        <div>
          <h3 className="deck-name">{def.name}</h3>
          <p className="deck-meta mono">
            {FAMILY_META[def.family].label} · {demo.bpm ?? 100} bpm · {envDisplayName(demo.environment)} ·{' '}
            {def.articulations.length} movements
          </p>
        </div>
        <button type="button" className="text-link" onClick={() => navigate(`/studio?instrument=${def.id}`)}>
          Open in Studio <Icon name="arrow" size={14} />
        </button>
      </div>

      <div className="deck-foot mono">
        {error ? (
          <span className="error-text">{error}</span>
        ) : status === 'rendering' ? (
          'rendering in your browser…'
        ) : audio ? (
          `rendered live in ${Math.round(renderMs ?? 0)} ms · ${audio.duration.toFixed(1)} s · 0 samples used`
        ) : (
          'press play — synthesized right here, no samples, no server'
        )}
      </div>
    </div>
  );
}

function Ticker() {
  const names = useMemo(() => listInstruments().map((i) => i.name), []);
  const loop = [...names, ...names];
  return (
    <div className="ticker" aria-hidden="true">
      <div className="ticker-track">
        {loop.map((name, i) => (
          <span className="ticker-item" key={`${name}-${i}`}>
            {name}
            <i />
          </span>
        ))}
      </div>
    </div>
  );
}

function SectionHead({
  index,
  kicker,
  title,
  lede,
}: {
  index: string;
  kicker: string;
  title: ReactNode;
  lede?: string;
}) {
  return (
    <div className="section-head">
      <p className="eyebrow">
        <span className="eyebrow-index">{index}</span> {kicker}
      </p>
      <h2 className="section-title">{title}</h2>
      {lede && <p className="section-lede">{lede}</p>}
    </div>
  );
}

const DEMO_SONG_JSON = `{
  "title": "Midnight commute",
  "bpm": 84,
  "environment": { "id": "lofi", "params": { "mix": 0.28 } },
  "tracks": [
    {
      "instrument": "rhodes",
      "params": { "tone": 0.4, "bell": 0.35 },
      "events": [
        { "note": "D3", "at": 0, "duration": 2, "velocity": 0.6 },
        { "note": "F3", "at": 0, "duration": 2, "velocity": 0.5 },
        { "note": "A3", "at": 0, "duration": 2, "velocity": 0.52 },
        { "note": "C4", "at": 0, "duration": 2, "velocity": 0.58 }
      ]
    },
    {
      "instrument": "drum-kit",
      "events": [
        { "note": 60, "at": 0, "articulation": "kick", "velocity": 0.9 },
        { "note": 60, "at": 1, "articulation": "snare", "velocity": 0.72 }
      ]
    }
  ]
}`;

const STATS_JSON = `{
  "title": "Midnight commute",
  "instruments": ["rhodes", "drum-kit"],
  "events": 6,
  "durationSec": 14.2,
  "peakDb": -1.0,
  "rmsDb": -17.8,
  "nonFinite": 0,
  "silent": false,
  "renderMs": 612
}`;

export function LandingPage() {
  const instrumentList = useMemo(() => listInstruments(), []);
  const envList = useMemo(() => listEnvironments().filter((e) => e.id !== 'dry'), []);
  const totalArticulations = useMemo(
    () => instrumentList.reduce((sum, i) => sum + i.articulations.length, 0),
    [instrumentList],
  );
  const familyCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const inst of instrumentList) counts[inst.family] = (counts[inst.family] ?? 0) + 1;
    return counts;
  }, [instrumentList]);
  const sampleDef = hasInstrument('piano-grand') ? getInstrument('piano-grand') : instrumentList[0]!;
  const sliderSpecs = (getInstrument('piano-grand').params ?? []).slice(0, 3);
  const chips = sampleDef.articulations.slice(0, 6);
  const familiesShown = FAMILY_ORDER.filter((f) => (familyCounts[f] ?? 0) > 0);
  const skillIcons: Record<string, IconName> = {
    'instrum-music': 'wave',
    'instrum-compose': 'keys',
    'instrum-sound-design': 'electronic',
    'instrum-instrument-dev': 'sparkle',
  };

  return (
    <main>
      {/* ---------------------------------------------------------------- Hero */}
      <section className="hero">
        <div className="hero-glow hero-glow-a" aria-hidden="true" />
        <div className="hero-glow hero-glow-b" aria-hidden="true" />
        <div className="container hero-grid">
          <div className="hero-copy">
            <p className="eyebrow fade-up">
              <i className="live-dot" /> <span className="eyebrow-text">sample-free music engine · cli · agent skills</span>
            </p>
            <h1 className="hero-title fade-up" style={{ animationDelay: '60ms' }}>
              Give your AI agent the power to <em>generate music.</em>
            </h1>
            <p className="hero-lede fade-up" style={{ animationDelay: '120ms' }}>
              Instrum turns a few lines of JSON into finished, original audio —{' '}
              <strong>{instrumentList.length} synthesized instruments</strong>,{' '}
              <strong>{totalArticulations} playing techniques</strong> and <strong>{envList.length + 1} spaces</strong>.
              No samples. No DAW. Just code, and an agent that knows how to use it.
            </p>
            <div className="hero-actions fade-up" style={{ animationDelay: '180ms' }}>
              <a href="#/studio" className="btn btn-primary btn-lg">
                Open the studio <Icon name="arrow" size={17} />
              </a>
              <a href="#/agents" className="btn btn-ghost btn-lg">
                Set up your agent
              </a>
            </div>
            <div className="hero-install fade-up" style={{ animationDelay: '240ms' }}>
              <CommandBox command="npx -y instrum skills install" label="one command · Claude Code, opencode, Codex & friends" />
            </div>
            <ul className="hero-facts fade-up" style={{ animationDelay: '300ms' }}>
              <li>0 samples</li>
              <li>100% TypeScript</li>
              <li>works offline</li>
              <li>deterministic renders</li>
            </ul>
          </div>
          <div className="hero-deck fade-up" style={{ animationDelay: '160ms' }}>
            <HeroDeck />
          </div>
        </div>
      </section>

      <Ticker />

      {/* ------------------------------------------------------------ Families */}
      <section className="section" id="families">
        <div className="container">
          <SectionHead
            index="01"
            kicker="The instrument library"
            title={
              <>
                The whole orchestra, <em>in a JSON file.</em>
              </>
            }
            lede="Every family is covered — not with samples, but with real synthesis models: modal bars, bowed strings, Karplus-Strong plucks, reed formants, membrane drums, FM bells and analog oscillators. Every one of them ships with variables and movements."
          />
          <div className="family-grid">
            {familiesShown.map((family, i) => {
              const meta = FAMILY_META[family];
              const defs = instrumentList.filter((d) => d.family === family);
              return (
                <button
                  key={family}
                  type="button"
                  className="family-card"
                  style={{ ['--fam' as string]: meta.accent }}
                  onClick={() => navigate(`/studio?family=${family}`)}
                >
                  <div className="family-card-top">
                    <span className="family-icon">
                      <Icon name={family} size={22} />
                    </span>
                    <span className="family-index mono">{String(i + 1).padStart(2, '0')}</span>
                  </div>
                  <div className="family-count">
                    <span className="family-count-num">{String(defs.length).padStart(2, '0')}</span>
                    <span className="family-count-label">instruments</span>
                  </div>
                  <h3 className="family-name">{meta.label}</h3>
                  <p className="family-kicker mono">{meta.kicker}</p>
                  <p className="family-blurb">{meta.blurb}</p>
                  <p className="family-samples mono">
                    {defs
                      .slice(0, 3)
                      .map((d) => d.name.replace(/^(Concert |Solo |Steel-String |Alto |Great Highland )/, ''))
                      .join(' · ')}
                    {defs.length > 3 ? ` · +${defs.length - 3}` : ''}
                  </p>
                  <span className="family-go">
                    Explore {meta.label.toLowerCase()} <Icon name="arrow" size={15} />
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* ---------------------------------------------------------- Expression */}
      <section className="section section-tight">
        <div className="container">
          <SectionHead
            index="02"
            kicker="Three layers of expression"
            title={
              <>
                Not presets. <em>Performances.</em>
              </>
            }
            lede="An Instrum instrument isn't a frozen soundfont. It's a small physical model with movements, variables and a room — and every layer can change from note to note."
          />
          <div className="expression-grid">
            <article className="expr-card">
              <p className="expr-number mono">A · Movements</p>
              <h3 className="expr-title">Playing techniques, not just samples</h3>
              <p className="expr-body">
                Pluck it, bow it, mute it, stop it, growl it, strum it, bend it, flutter it. Articulations change the
                way the instrument makes sound — pizzicato, spiccato, flutter-tongue, harmon-mute, wah, rim, ghost
                note, {totalArticulations - 6}+ more across the library.
              </p>
              <div className="chip-cloud">
                {chips.map((chip, i) => (
                  <span key={chip.id} className={`chip ${i === 0 ? 'chip-active' : ''}`}>
                    {chip.id}
                  </span>
                ))}
                <span className="chip chip-more">+{totalArticulations} total</span>
              </div>
            </article>

            <article className="expr-card">
              <p className="expr-number mono">B · Variables</p>
              <h3 className="expr-title">Every knob that moves the air</h3>
              <p className="expr-body">
                Brightness, drive, breath, bleed, decay, detune, hammer, buzz, wobble. Variables work per instrument
                or per track — and any single note can override them for one bright accent or one whispered
                ghost note.
              </p>
              <div className="mini-sliders">
                {sliderSpecs.map((spec, i) => {
                  if (spec.type !== 'number' && spec.type !== undefined) return null;
                  if (!('min' in spec)) return null;
                  const pct = [64, 38, 72][i] ?? 50;
                  const defPct = Math.round(((spec.default - spec.min) / (spec.max - spec.min)) * 100);
                  return (
                    <div className="mini-slider" key={spec.key}>
                      <div className="mini-slider-head">
                        <span>{spec.label ?? spec.key}</span>
                        <span className="mono">{(spec.min + ((spec.max - spec.min) * pct) / 100).toFixed(2)}</span>
                      </div>
                      <div className="mini-track">
                        <span className="mini-tick" style={{ left: `${defPct}%` }} />
                        <span className="mini-fill" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </article>

            <article className="expr-card">
              <p className="expr-number mono">C · Spaces</p>
              <h3 className="expr-title">A room for every mood</h3>
              <p className="expr-body">
                Fourteen environments built from algorithmic reverb, echo, chorus, tape and filters — from a tight
                studio to a six-second cathedral, a cave, a warped cassette or the bottom of the sea. Dial mix, size
                and tone, and the whole mix moves with it.
              </p>
              <div className="env-cloud">
                {envList.slice(0, 9).map((env, i) => (
                  <span key={env.id} className={`env-pill ${i === 3 ? 'is-on' : ''}`}>
                    {env.name}
                  </span>
                ))}
                <span className="env-pill env-pill-more">+{Math.max(0, envList.length - 9)} more</span>
              </div>
            </article>
          </div>
        </div>
      </section>

      {/* ---------------------------------------------------------------- Loop */}
      <section className="section loop-section">
        <div className="container">
          <div className="loop-grid">
            <div className="loop-copy">
              <SectionHead
                index="03"
                kicker="Built for agentic workflows"
                title={
                  <>
                    Discover. Compose. Render. <em>Listen. Repeat.</em>
                  </>
                }
                lede="Instrum is designed around the loop an AI agent actually runs. Machine-readable docs, strict validation with helpful errors, deterministic renders and measurable stats — so your agent can write, check and refine music without ever opening a DAW."
              />
              <ol className="loop-steps">
                <li>
                  <span className="loop-step-num mono">01</span>
                  <div>
                    <h4>Discover the palette</h4>
                    <p>The agent lists instruments and reads variables, movements and demos as JSON.</p>
                  </div>
                </li>
                <li>
                  <span className="loop-step-num mono">02</span>
                  <div>
                    <h4>Write a score, not code</h4>
                    <p>Beats, note names, velocities, articulations and variables — plain JSON that's easy to diff and repair.</p>
                  </div>
                </li>
                <li>
                  <span className="loop-step-num mono">03</span>
                  <div>
                    <h4>Render anywhere</h4>
                    <p>One command in the terminal, a function in Node, or the browser — same engine, same result.</p>
                  </div>
                </li>
                <li>
                  <span className="loop-step-num mono">04</span>
                  <div>
                    <h4>Read the stats, iterate</h4>
                    <p>Duration, peak, RMS and render time come back as JSON. Change the score, render again, keep the best take.</p>
                  </div>
                </li>
              </ol>
              <a href="#/agents" className="btn btn-primary">
                Get the agent kit <Icon name="arrow" size={16} />
              </a>
            </div>
            <div className="loop-code">
              <CodeBlock
                title={
                  <>
                    <span className="dot dot-red" />
                    terminal · discover
                  </>
                }
                code={`$ npx -y instrum inspect rhodes --json

{
  "id": "rhodes",
  "family": "keys",
  "params": [ { "key": "bell", "default": 0.4 }, ... ],
  "articulations": [
    { "id": "natural" }, { "id": "soft" },
    { "id": "bark" }, { "id": "bell" }, ...
  ],
  "demos": [ { "name": "Midnight chords", "bpm": 84 } ]
}`}
              />
              <CodeBlock
                title={
                  <>
                    <span className="dot dot-amber" />
                    song.json
                  </>
                }
                code={DEMO_SONG_JSON}
                scroll={false}
              />
              <div className="loop-code-row">
                <CommandBox command="npx -y instrum render song.json -o song.wav --stats" />
              </div>
              <CodeBlock
                title={
                  <>
                    <span className="dot dot-lime" />
                    stats (stdout)
                  </>
                }
                code={STATS_JSON}
                scroll={false}
              />
            </div>
          </div>
        </div>
      </section>

      {/* -------------------------------------------------------------- Studio */}
      <section className="section">
        <div className="container studio-teaser">
          <div className="studio-teaser-copy">
            <SectionHead
              index="04"
              kicker="The studio"
              title={
                <>
                  Twist every knob. <em>Hear it instantly.</em>
                </>
              }
              lede="The same engine that powers the CLI runs in your browser. Pick an instrument from the shelf, shape it with movements and variables, drop it in a space, audition it from your keyboard — then take the generated JSON, TypeScript or agent prompt with you."
            />
            <ul className="check-list">
              <li>
                <Icon name="check" size={16} /> Live audition with play, stop and an on-screen keyboard
              </li>
              <li>
                <Icon name="check" size={16} /> Every variable and every movement as real controls
              </li>
              <li>
                <Icon name="check" size={16} /> Environment mixer with mix, size and tone
              </li>
              <li>
                <Icon name="check" size={16} /> Download the WAV, or copy JSON / TypeScript / CLI / agent prompt
              </li>
            </ul>
            <a href="#/studio" className="btn btn-primary btn-lg">
              Open the studio <Icon name="arrow" size={17} />
            </a>
          </div>
          <div className="chain-card">
            <div className="chain-head mono">
              <span>signal chain</span>
              <span className="chain-live">
                <i className="live-dot" /> 48 kHz · stereo · 0 samples
              </span>
            </div>
            {[
              { label: 'Instrument', value: 'Rhodes Electric Piano', sub: 'fm tine + tone body', icon: 'keys' as IconName },
              { label: 'Movement', value: 'bark', sub: 'hard, driven, tine-forward', icon: 'wave' as IconName },
              { label: 'Variables', value: 'bell 0.62 · drive 0.48 · tone 0.57', sub: 'per-note overridable', icon: 'electronic' as IconName },
              { label: 'Space', value: 'Tremolo · mix 0.28 · size 1.1', sub: 'algorithmic reverb · plate', icon: 'sparkle' as IconName },
              { label: 'Output', value: 'song.wav', sub: '48 kHz · 16-bit · −1.0 dBFS peak', icon: 'download' as IconName },
            ].map((row, i) => (
              <div className="chain-row" key={row.label} style={{ animationDelay: `${i * 120}ms` }}>
                <span className="chain-step mono">{String(i + 1).padStart(2, '0')}</span>
                <span className="chain-icon">
                  <Icon name={row.icon} size={18} />
                </span>
                <div className="chain-row-text">
                  <span className="chain-label mono">{row.label}</span>
                  <span className="chain-value">{row.value}</span>
                  <span className="chain-sub mono">{row.sub}</span>
                </div>
                {i < 4 && <span className="chain-arrow" aria-hidden="true" />}
              </div>
            ))}
            <div className="chain-wave" aria-hidden="true">
              {Array.from({ length: 80 }, (_, i) => {
                const v = Math.abs(Math.sin(i * 0.33) * Math.cos(i * 0.11 + 0.7)) * Math.exp(-i / 120);
                return <span key={i} style={{ height: `${Math.max(6, Math.round(v * 100))}%` }} />;
              })}
            </div>
          </div>
        </div>
      </section>

      {/* -------------------------------------------------------------- Skills */}
      <section className="section section-skills">
        <div className="container">
          <SectionHead
            index="05"
            kicker="Agent skills"
            title={
              <>
                Teach your agent to <em>play.</em>
              </>
            }
            lede="Skills are plain Markdown guides that install into your agent's skill folder. No MCP server to configure, no keys to paste. One command, restart, and ask."
          />
          <div className="skills-grid">
            {SKILLS.map((skill) => (
              <article className={`skill-card ${skill.installedByDefault ? '' : 'skill-card-extra'}`} key={skill.name}>
                <div className="skill-card-top">
                  <span className="skill-icon">
                    <Icon name={skillIcons[skill.name] ?? 'sparkle'} size={20} />
                  </span>
                  <code className="skill-name">{skill.name}</code>
                </div>
                <h3 className="skill-title">{skill.title}</h3>
                <p className="skill-tagline">{skill.tagline}</p>
                <p className="skill-desc">{skill.description.split('. ').slice(0, 2).join('. ').slice(0, 170)}…</p>
                <a href="#/agents" className="text-link">
                  Read the skill <Icon name="arrow" size={14} />
                </a>
              </article>
            ))}
          </div>
          <div className="skills-cta">
            <CommandBox command="npx -y instrum skills install" />
            <a href="#/agents" className="btn btn-ghost">
              Explore the agent kit <Icon name="arrow" size={15} />
            </a>
          </div>
        </div>
      </section>

      {/* ----------------------------------------------------------- Final CTA */}
      <section className="final-cta">
        <div className="container final-cta-inner">
          <p className="eyebrow">
            <i className="live-dot" /> <span className="eyebrow-text">ready when your agent is</span>
          </p>
          <h2 className="final-title">
            Stop describing the music.
            <br />
            <em>Start rendering it.</em>
          </h2>
          <div className="final-actions">
            <a href="#/studio" className="btn btn-primary btn-lg">
              Open the studio <Icon name="arrow" size={17} />
            </a>
            <a href="#/agents" className="btn btn-ghost btn-lg">
              Install agent skills
            </a>
          </div>
          <CommandBox command="npx -y instrum render song.json -o song.wav" className="final-command" tone="plain" />
        </div>
      </section>
    </main>
  );
}
