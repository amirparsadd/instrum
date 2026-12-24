import { useEffect, useRef, useState } from 'react';
import { moods, styles } from '../../../../packages/cli/src/compose';
import { CopyButton, Icon } from '../components/Icon';
import { Keyboard } from '../components/Keyboard';
import { auditionKey, type PlaybackHandle } from '../lib/audio';
import { listInstruments, listEnvironments } from '../lib/instrum';
import { buildKeyboardNote, defaultInstrumentParams } from '../lib/patterns';
import { downloadText } from '../lib/scripts';
import { skillByName } from '../lib/skillData';
import { FAMILY_META, FAMILY_ORDER } from '../lib/families';

const instruments = listInstruments().sort((a, b) => a.name.localeCompare(b.name));
const skill = skillByName('instrum-music')!;

function MiniStudio() {
  const [index, setIndex] = useState(() => instruments.findIndex((i) => i.id === 'piano-grand'));
  const [active, setActive] = useState(false);
  const [error, setError] = useState('');
  const voices = useRef(new Set<PlaybackHandle>());
  const instrument = instruments[index] ?? instruments[0]!;
  function stopKeys() { for (const voice of voices.current) voice.stop(); }
  useEffect(() => stopKeys, []);
  function audition(note: number, velocity: number, room: boolean) {
    try {
      const input = buildKeyboardNote(instrument, defaultInstrumentParams(instrument), 'auto', note, velocity, room);
      return auditionKey(input, voices.current, (active, error) => {
        setActive(active);
        setError(error ?? '');
      });
    } catch (e) { setError(String(e)); }
  }
  function change(next: number) {
    stopKeys();
    setActive(false);
    setError('');
    setIndex((next + instruments.length) % instruments.length);
  }
  return (
    <div className="demo">
      <div className="machine">
        <div className="engraving">
          <b>instrum</b>
          <span>POLY–01</span>
          <i />
          <small>● ON</small>
        </div>
        <div className="panel">
          <div className="lcd">
            <small>
              {String(index + 1).padStart(2, '0')} / {instruments.length}　 {instrument.family}
            </small>
            <strong>{instrument.name} ▾</strong>
            <select aria-label="Instrument" value={index} onChange={(e) => change(Number(e.target.value))}>
              {instruments.map((item, i) => (
                <option key={item.id} value={i}>
                  {item.name}
                </option>
              ))}
            </select>
            <svg viewBox="0 0 300 36" preserveAspectRatio="none" aria-hidden="true">
              {Array.from({ length: 100 }, (_, i) => {
                const h =
                  1 + 15 * Math.abs(Math.sin(i * 0.18 + index) * Math.cos(i * 0.057) + 0.08 * Math.sin(i * 4));
                return (
                  <path key={i} d={`M${3 * i + 1} ${18 - h}v${2 * h}`} stroke="currentColor" strokeWidth="1.8" />
                );
              })}
            </svg>
          </div>
          <div className="switches">
            <small>PRESET</small>
            <button aria-label="Previous instrument" onClick={() => change(index - 1)}>
              ◀
            </button>
            <button aria-label="Next instrument" onClick={() => change(index + 1)}>
              ▶
            </button>
          </div>
          <div className="speaker" aria-hidden="true" />
        </div>
        <Keyboard instrument={instrument.id} onNote={audition} />
      </div>
      <div className="caption">
        <span>
          <i className={active ? 'lit' : ''} /> {error || 'Hold a key to play'}
        </span>
        <a href={'#/studio?instrument=' + instrument.id}>Open in studio ↗</a>
      </div>
    </div>
  );
}

function Wizard({ query }: { query: URLSearchParams }) {
  const initialStyle = Object.keys(styles).find((s) => s === query.get('style')) ?? 'lofi';
  const preset = styles[initialStyle]!;
  const selected = [...new Set(query.get('band')?.split(','))].filter((id) =>
    instruments.some((i) => i.id === id)
  );
  const [style, setStyle] = useState(initialStyle);
  const [mood, setMood] = useState<string>(moods.find((m) => m === query.get('mood')) ?? preset.mood);
  const [bars, setBars] = useState(query.get('bars') ?? '16');
  const [band, setBand] = useState(selected.length ? selected : preset.band);
  const valid = Number.isInteger(+bars) && +bars >= 4 && +bars <= 128 && band.length > 0;
  const share = new URL(window.location.href);
  share.hash = '/wizard?' + new URLSearchParams({ style, mood, bars, band: band.join(',') });
  const names = band.map((id) => instruments.find((i) => i.id === id)?.name ?? id);
  const brief = `Use Instrum to make a ${Number(
    bars
  )}-bar ${style} track with a ${mood} feel. Use ${new Intl.ListFormat('en').format(
    names
  )}. Save the audio and editable score.`;
  const command = `npx instrum make ${style} --mood ${mood} --bars ${Number(bars)} -i ${band.join(
    ','
  )} -o ${style}.wav`;
  return (
    <section id="wizard" className="workbench">
      <div className="container">
        <div className="label">
          <Icon name="sparkle" size={16} /> Song wizard
        </div>
        <h2>Pick your sound.</h2>
        <p>Choose a style and mood. Keep the suggested band or swap in your favorite instruments.</p>
        <div className="fields">
          <label>
            01　Style
            <select
              value={style}
              onChange={(e) => {
                const next = e.target.value;
                setStyle(next);
                setMood(styles[next]!.mood);
                setBand(styles[next]!.band);
              }}
            >
              {Object.keys(styles).map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
          <label>
            02　Mood
            <select value={mood} onChange={(e) => setMood(e.target.value)}>
              {moods.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </label>
          <label>
            03　Length in bars
            <input type="number" min="4" max="128" value={bars} onChange={(e) => setBars(e.target.value)} />
          </label>
        </div>
        <div className="band">
          04　Instruments
          {band.map((id, index) => (
            <button key={id} onClick={() => setBand(band.filter((i) => i !== id))} aria-label={'Remove ' + id}>
              {names[index]} ×
            </button>
          ))}
          <select aria-label="Add instrument" value="" onChange={(e) => setBand([...band, e.target.value])}>
            <option disabled value="">
              + Add
            </option>
            {instruments
              .filter((i) => !band.includes(i.id))
              .map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
          </select>
        </div>
        {valid ? (
          <>
            <p>
              Paste this into your AI assistant after{' '}
              <a href="#/agents" className="text-link">
                setting up Instrum
              </a>
              .
            </p>
            <div className="output">
              <span>{brief}</span>
              <CopyButton key={brief} text={brief} label="Copy prompt" />
            </div>
            <div className="share">
              <CopyButton key={share.href} text={share.href} label="Copy setup link" copiedLabel="Link copied" />
            </div>
            <details>
              <summary>Use the terminal instead</summary>
              <p>With Node.js 22.12 or newer, run this in the folder where you want to save your song.</p>
              <div className="output">
                <code>{command}</code>
                <CopyButton key={command} text={command} label="Copy command" />
              </div>
            </details>
          </>
        ) : (
          <p role="alert">Choose at least one instrument and 4–128 whole bars.</p>
        )}
      </div>
    </section>
  );
}

export function LandingPage({ query }: { query: URLSearchParams }) {
  return (
    <main className="home">
      <section className="intro container">
        <div>
          <div className="label">
            <Icon name="wave" size={19} /> Free & open source
          </div>
          <h1>
            The DAW
            <br />
            <em>for your agents.</em>
          </h1>
          <p>
            Tell your AI what you want to hear, import a MIDI or Guitar Pro file, or play any of {instruments.length}{' '}
            instruments right here and save the sound you like.
          </p>
          <div className="actions">
            <a className="btn btn-primary btn-lg" href="#/studio">
              <Icon name="play" size={16} /> Try the studio
            </a>
            <button
              className="btn btn-ghost btn-lg"
              onClick={() => downloadText('SKILL.md', skill.raw, 'text/markdown')}
            >
              <Icon name="download" size={17} /> Download skill
            </button>
          </div>
          <a className="setup" href="#/agents">
            Set up your AI assistant ↗
          </a>
        </div>
        <MiniStudio />
      </section>
      <Wizard key={query.toString()} query={query} />
      <section className="container library">
        <div className="label">Instrument library</div>
        <h2>
          {instruments.length} instruments. {listEnvironments().length} spaces.
        </h2>
        <p>Pick an instrument, try it in different rooms and save your favorite take.</p>
        <div className="shelf">
          {FAMILY_ORDER.map((f) => (
            <a key={f} href={'#/studio?family=' + f}>
              <Icon name={f} size={22} />
              {FAMILY_META[f].label}
              <small>{instruments.filter((i) => i.family === f).length} ↗</small>
            </a>
          ))}
        </div>
      </section>
    </main>
  );
}
