import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CodeBlock } from '../components/CodeBlock';
import { Icon } from '../components/Icon';
import { Keyboard } from '../components/Keyboard';
import { ParamControl } from '../components/ParamControl';
import { Waveform } from '../components/Waveform';
import { nextPaint, playAudio, type PlaybackHandle } from '../lib/audio';
import { FAMILY_META, FAMILY_ORDER } from '../lib/families';
import {
  analyzeAudio,
  defaultParams,
  encodeWav,
  gainToDb,
  getEnvironment,
  getInstrument,
  hasInstrument,
  listEnvironments,
  listInstruments,
  renderComposition,
  type EnvironmentDefinition,
  type InstrumentFamily,
  type ParamOverrides,
  type ParamSpec,
  type ParamValue,
  type RenderedAudio,
} from '../lib/instrum';
import {
  buildKeyboardNote,
  buildSong,
  defaultInstrumentParams,
  defaultPattern,
  getPatterns,
  parseEnvRef,
  safeEnvDef,
  type StudioPattern,
  type StudioState,
} from '../lib/patterns';
import { buildScripts, downloadBinary, downloadText, shortPrompt } from '../lib/scripts';

const ENVIRONMENTS: EnvironmentDefinition[] = [...listEnvironments()].sort(
  (a, b) => (a.id === 'dry' ? -1 : 0) - (b.id === 'dry' ? -1 : 0) || a.name.localeCompare(b.name),
);

interface SoundState {
  instrumentId: string;
  params: ParamOverrides;
  articulation: string; // 'auto' | articulation id
  patternId: string;
  envId: string;
  envParams: ParamOverrides;
}

interface RenderedState {
  key: string;
  audio: RenderedAudio;
  ms: number;
}

/** Defaults + validated overrides → always a complete variable bag. */
function fillParams(specs: readonly ParamSpec[] | undefined, overrides: ParamOverrides | undefined): ParamOverrides {
  const result = defaultParams(specs ?? []);
  if (!overrides) return result;
  for (const spec of specs ?? []) {
    const value = overrides[spec.key];
    if (value === undefined) continue;
    if (spec.type === 'enum') {
      if (typeof value === 'string' && spec.options.includes(value)) result[spec.key] = value;
    } else if (spec.type === 'boolean') {
      if (typeof value === 'boolean') result[spec.key] = value;
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      result[spec.key] = Math.min(spec.max, Math.max(spec.min, value));
    }
  }
  return result;
}

function getEnvSafe(id: string): EnvironmentDefinition | null {
  try {
    return getEnvironment(id);
  } catch {
    return null;
  }
}

function makeSoundState(instrumentId: string): SoundState {
  const def = getInstrument(instrumentId);
  const pattern = defaultPattern(def);
  const parsed = pattern.kind === 'demo' ? parseEnvRef(pattern.environment, 'dry') : { id: 'dry', overrides: {} };
  const envId = ENVIRONMENTS.some((e) => e.id === parsed.id) ? parsed.id : 'dry';
  const envDef = getEnvSafe(envId);
  return {
    instrumentId,
    params: defaultInstrumentParams(def),
    articulation: 'auto',
    patternId: pattern.id,
    envId,
    envParams: fillParams(envDef?.params, parsed.overrides),
  };
}

function initialStudio(query: URLSearchParams): { sound: SoundState; familyFilter: string } {
  const all = listInstruments();
  const familyParam = query.get('family');
  const validFamily = familyParam && FAMILY_ORDER.includes(familyParam as InstrumentFamily) ? familyParam : null;
  let id = query.get('instrument');
  if (!id || !hasInstrument(id)) {
    id =
      (validFamily ? all.find((i) => i.family === validFamily)?.id : undefined) ??
      (hasInstrument('piano-grand') ? 'piano-grand' : all[0]?.id);
  }
  if (!id) throw new Error('No instruments are registered.');
  return { sound: makeSoundState(id), familyFilter: validFamily ?? 'all' };
}

type ScriptTab = 'json' | 'typescript' | 'cli' | 'prompt';

const SCRIPT_TABS: Array<{ id: ScriptTab; label: string }> = [
  { id: 'json', label: 'JSON' },
  { id: 'typescript', label: 'TypeScript' },
  { id: 'cli', label: 'CLI' },
  { id: 'prompt', label: 'Agent prompt' },
];

export function StudioPage({ query }: { query: URLSearchParams }) {
  const initial = useMemo(() => initialStudio(query), [query]);
  const [sound, setSound] = useState<SoundState>(initial.sound);
  const [familyFilter, setFamilyFilter] = useState<string>(initial.familyFilter);
  const [search, setSearch] = useState('');
  const [rendered, setRendered] = useState<RenderedState | null>(null);
  const [rendering, setRendering] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scriptTab, setScriptTab] = useState<ScriptTab>('json');

  const playbackRef = useRef<PlaybackHandle | null>(null);
  const keyHandlesRef = useRef<Set<PlaybackHandle>>(new Set());
  const progressRef = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);

  // Keep the selected instrument visible inside the (scrollable) sidebar list.
  useEffect(() => {
    const list = listRef.current;
    const active = list?.querySelector<HTMLElement>('.inst-item.is-active');
    if (!list || !active) return;
    const top = active.offsetTop;
    const bottom = top + active.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = Math.max(0, top - 8);
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight + 8;
  }, [sound.instrumentId, familyFilter, search]);

  const stopTransport = useCallback((): void => {
    playbackRef.current?.stop();
    playbackRef.current = null;
    progressRef.current = 0;
    setPlaying(false);
  }, []);

  const stopKeys = useCallback((): void => {
    for (const handle of keyHandlesRef.current) handle.stop();
    keyHandlesRef.current.clear();
  }, []);

  useEffect(() => {
    return () => {
      playbackRef.current?.stop();
      for (const handle of keyHandlesRef.current) handle.stop();
    };
  }, []);

  // ------------------------------------------------------------------ Derived
  const def = getInstrument(sound.instrumentId);
  const patterns = useMemo(() => getPatterns(def), [def]);
  const pattern: StudioPattern = patterns.find((p) => p.id === sound.patternId) ?? patterns[0]!;
  const envDef = getEnvSafe(sound.envId);
  const resolvedParams = useMemo(() => fillParams(def.params, sound.params), [def, sound.params]);
  const resolvedEnvParams = useMemo(
    () => fillParams(envDef?.params, sound.envParams),
    [envDef, sound.envParams],
  );
  const studioState: StudioState = useMemo(
    () => ({
      def,
      params: resolvedParams,
      articulation: sound.articulation,
      envId: sound.envId,
      envParams: resolvedEnvParams,
      pattern,
    }),
    [def, resolvedParams, sound.articulation, sound.envId, resolvedEnvParams, pattern],
  );
  const built = useMemo(() => buildSong(studioState, envDef), [studioState, envDef]);
  const audioKey = useMemo(() => JSON.stringify(built.composition), [built]);
  const scripts = useMemo(() => buildScripts(built.composition, def), [built, def]);

  const fresh = Boolean(rendered && rendered.key === audioKey);
  const audioForDisplay = rendered?.audio ?? null;
  const analysis = useMemo(() => {
    if (!rendered || rendered.key !== audioKey) return null;
    return analyzeAudio(rendered.audio);
  }, [rendered, audioKey]);
  const eventCount = pattern.events.length;
  const activeArt = sound.articulation === 'auto' ? null : def.articulations.find((a) => a.id === sound.articulation);
  const demoArtIds = useMemo(() => {
    const ids: string[] = [];
    for (const ev of pattern.events) {
      if (ev.articulation && !ids.includes(ev.articulation)) ids.push(ev.articulation);
    }
    return ids;
  }, [pattern]);

  const instrumentList = useMemo(() => listInstruments(), []);
  const familyCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const inst of instrumentList) counts[inst.family] = (counts[inst.family] ?? 0) + 1;
    return counts;
  }, [instrumentList]);

  const filteredInstruments = useMemo(() => {
    const q = search.trim().toLowerCase();
    const shown = instrumentList.filter((inst) => {
      if (familyFilter !== 'all' && inst.family !== familyFilter) return false;
      if (!q) return true;
      return `${inst.id} ${inst.name} ${inst.family} ${inst.description} ${(inst.tags ?? []).join(' ')}`
        .toLowerCase()
        .includes(q);
    });
    if (familyFilter !== 'all' || q) return shown;
    return [...shown].sort((a, b) => {
      const fa = FAMILY_ORDER.indexOf(a.family);
      const fb = FAMILY_ORDER.indexOf(b.family);
      return fa - fb || a.id.localeCompare(b.id);
    });
  }, [instrumentList, familyFilter, search]);

  // ----------------------------------------------------------------- Handlers
  const beginChange = useCallback((): void => {
    stopTransport();
    stopKeys();
    setError(null);
  }, [stopTransport, stopKeys]);

  const selectInstrument = (id: string): void => {
    if (id === sound.instrumentId) return;
    beginChange();
    setSound(makeSoundState(id));
    setRendered(null);
  };

  const setParam = (key: string, value: ParamValue): void => {
    beginChange();
    setSound((s) => ({ ...s, params: { ...s.params, [key]: value } }));
  };

  const setArticulation = (articulation: string): void => {
    beginChange();
    setSound((s) => ({ ...s, articulation }));
  };

  const selectPattern = (patternId: string): void => {
    const next = patterns.find((p) => p.id === patternId);
    if (!next) return;
    beginChange();
    setSound((s) => {
      if (next.kind === 'test') return { ...s, patternId: next.id };
      const parsed = parseEnvRef(next.environment, 'dry');
      const envId = ENVIRONMENTS.some((e) => e.id === parsed.id) ? parsed.id : 'dry';
      const nextEnv = getEnvSafe(envId);
      return { ...s, patternId: next.id, envId, envParams: fillParams(nextEnv?.params, parsed.overrides) };
    });
  };

  const setEnvId = (envId: string): void => {
    beginChange();
    const nextEnv = getEnvSafe(envId);
    setSound((s) => ({
      ...s,
      envId,
      envParams: fillParams(nextEnv?.params, envId === 'dry' ? {} : undefined),
    }));
  };

  const setEnvParam = (key: string, value: ParamValue): void => {
    beginChange();
    setSound((s) => ({ ...s, envParams: { ...s.envParams, [key]: value } }));
  };

  const resetSound = (): void => {
    beginChange();
    setSound(makeSoundState(sound.instrumentId));
  };

  const selectFamily = (family: string): void => {
    setFamilyFilter(family);
    if (family !== 'all') {
      const first = instrumentList.find((i) => i.family === family);
      if (first && first.id !== sound.instrumentId) selectInstrument(first.id);
    }
  };

  // ------------------------------------------------------------------- Audio
  const renderCurrent = async (): Promise<RenderedState | null> => {
    if (rendered && rendered.key === audioKey) return rendered;
    const t0 = performance.now();
    try {
      const audio = renderComposition(built.composition, { sampleRate: 48000 });
      const next: RenderedState = { key: audioKey, audio, ms: performance.now() - t0 };
      setRendered(next);
      return next;
    } catch (err) {
      setError((err as Error).message);
      return null;
    }
  };

  const handlePlay = async (): Promise<void> => {
    if (rendering) return;
    if (playing) {
      stopTransport();
      return;
    }
    stopTransport();
    stopKeys();
    setError(null);
    setRendering(true);
    await nextPaint();
    const current = await renderCurrent();
    setRendering(false);
    if (!current) return;
    setPlaying(true);
    playbackRef.current = playAudio(
      current.audio,
      (fraction) => {
        progressRef.current = fraction;
      },
      () => {
        playbackRef.current = null;
        progressRef.current = 0;
        setPlaying(false);
      },
    );
  };

  const handleDownloadWav = async (): Promise<void> => {
    if (rendering) return;
    stopTransport();
    setError(null);
    setRendering(true);
    await nextPaint();
    const current = await renderCurrent();
    setRendering(false);
    if (!current) return;
    const bytes = encodeWav(current.audio, { bitDepth: 16 });
    downloadBinary(scripts.wavName, bytes, 'audio/wav');
  };

  const handleNote = (note: number): void => {
    try {
      const composition = buildKeyboardNote(def, resolvedParams, sound.articulation, note);
      const audio = renderComposition(composition, { sampleRate: 48000, tail: 0.05 });
      if (keyHandlesRef.current.size >= 10) {
        const oldest = keyHandlesRef.current.values().next().value as PlaybackHandle | undefined;
        if (oldest) {
          oldest.stop();
          keyHandlesRef.current.delete(oldest);
        }
      }
      const handle = playAudio(audio, undefined, () => {
        keyHandlesRef.current.delete(handle);
      });
      keyHandlesRef.current.add(handle);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  // ------------------------------------------------------------------ Scripts
  const scriptCode =
    scriptTab === 'json'
      ? scripts.json
      : scriptTab === 'typescript'
        ? scripts.typescript
        : scriptTab === 'cli'
          ? scripts.cli
          : scripts.prompt;
  const scriptTitle =
    scriptTab === 'json'
      ? scripts.jsonName
      : scriptTab === 'typescript'
        ? scripts.tsName
        : scriptTab === 'cli'
          ? 'terminal'
          : 'prompt for your agent';
  const scriptActions =
    scriptTab === 'json' ? (
      <button
        type="button"
        className="copy-btn"
        onClick={() => downloadText(scripts.jsonName, scripts.json, 'application/json')}
      >
        <Icon name="download" size={14} />
        <span>Download</span>
      </button>
    ) : scriptTab === 'typescript' ? (
      <button
        type="button"
        className="copy-btn"
        onClick={() => downloadText(scripts.tsName, scripts.typescript, 'text/typescript')}
      >
        <Icon name="download" size={14} />
        <span>Download</span>
      </button>
    ) : undefined;

  const famMeta = FAMILY_META[def.family];

  return (
    <main className="studio-page">
      <div className="container studio-shell">
        {/* ------------------------------------------------------------ Sidebar */}
        <aside className="studio-sidebar" aria-label="Instrument browser">
          <div className="sidebar-head">
            <h1 className="sidebar-title">Studio</h1>
            <p className="sidebar-sub mono">
              {instrumentList.length} instruments · {Object.keys(familyCounts).length} families
            </p>
          </div>

          <label className="search-box">
            <Icon name="search" size={16} />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search instruments, tags…"
              aria-label="Search instruments"
            />
            {search && (
              <button type="button" className="search-clear" onClick={() => setSearch('')} aria-label="Clear search">
                ×
              </button>
            )}
          </label>

          <div className="family-filter" role="group" aria-label="Filter by family">
            <button
              type="button"
              className={`filter-pill ${familyFilter === 'all' ? 'is-active' : ''}`}
              onClick={() => selectFamily('all')}
            >
              All <span>{instrumentList.length}</span>
            </button>
            {FAMILY_ORDER.filter((f) => familyCounts[f]).map((family) => (
              <button
                key={family}
                type="button"
                className={`filter-pill ${familyFilter === family ? 'is-active' : ''}`}
                style={{ ['--fam' as string]: FAMILY_META[family].accent }}
                onClick={() => selectFamily(family)}
              >
                {FAMILY_META[family].label} <span>{familyCounts[family]}</span>
              </button>
            ))}
          </div>

          <div className="instrument-list" ref={listRef}>
            {filteredInstruments.map((inst) => {
              const active = inst.id === sound.instrumentId;
              return (
                <button
                  key={inst.id}
                  type="button"
                  className={`inst-item ${active ? 'is-active' : ''}`}
                  style={{ ['--fam' as string]: FAMILY_META[inst.family].accent }}
                  aria-current={active ? 'true' : undefined}
                  onClick={() => selectInstrument(inst.id)}
                >
                  <span className="inst-item-icon">
                    <Icon name={inst.family} size={16} />
                  </span>
                  <span className="inst-item-text">
                    <span className="inst-item-name">{inst.name}</span>
                    <span className="inst-item-meta mono">
                      {inst.family} · {inst.articulations.length} movements
                    </span>
                  </span>
                </button>
              );
            })}
            {filteredInstruments.length === 0 && (
              <p className="sidebar-empty">
                No instruments match &ldquo;{search}&rdquo;.
                <button
                  type="button"
                  className="text-link"
                  onClick={() => {
                    setSearch('');
                    setFamilyFilter('all');
                  }}
                >
                  Clear filters
                </button>
              </p>
            )}
          </div>
        </aside>

        {/* --------------------------------------------------------------- Main */}
        <section className="studio-main">
          <header className="inst-head">
            <div className="inst-head-top">
              <span className="inst-family-badge" style={{ ['--fam' as string]: famMeta.accent }}>
                <Icon name={def.family} size={14} /> {famMeta.label}
              </span>
              <span className="mono inst-id">#{def.id}</span>
            </div>
            <h2 className="inst-name">{def.name}</h2>
            <p className="inst-desc">{def.description}</p>
            {def.tags?.length ? (
              <div className="inst-tags">
                {def.tags.map((tag) => (
                  <span key={tag} className="tag mono">
                    #{tag}
                  </span>
                ))}
              </div>
            ) : null}
          </header>

          <div className="transport-card">
            <div className="transport-top">
              <div className="pattern-picker">
                <label htmlFor="pattern-select" className="field-label mono">
                  Pattern
                </label>
                <select
                  id="pattern-select"
                  className="select select-pattern"
                  value={pattern.id}
                  onChange={(e) => selectPattern(e.target.value)}
                >
                  <optgroup label="Instrument demos">
                    {patterns
                      .filter((p) => p.kind === 'demo')
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} · {p.bpm} bpm
                        </option>
                      ))}
                  </optgroup>
                  <optgroup label="Test patterns">
                    {patterns
                      .filter((p) => p.kind === 'test')
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                  </optgroup>
                </select>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={resetSound} title="Reset variables, movement and space to defaults">
                <Icon name="refresh" size={14} /> Reset sound
              </button>
            </div>

            <Waveform
              audio={audioForDisplay}
              playing={playing}
              stale={!fresh && Boolean(rendered)}
              getProgress={() => progressRef.current}
            />

            <div className="transport-bar">
              <button
                type="button"
                className={`btn play-btn ${playing ? 'btn-soft' : 'btn-primary'}`}
                onClick={() => void handlePlay()}
                disabled={rendering}
              >
                {rendering ? (
                  <>
                    <span className="spinner spinner-dark" /> Rendering…
                  </>
                ) : playing ? (
                  <>
                    <Icon name="stop" size={15} /> Stop
                  </>
                ) : (
                  <>
                    <Icon name="play" size={15} /> Play {pattern.kind === 'demo' ? 'demo' : 'pattern'}
                  </>
                )}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => void handleDownloadWav()}
                disabled={rendering}
                title="Render the current settings in your browser and download a 16-bit WAV"
              >
                <Icon name="download" size={16} /> Download WAV
              </button>
              <div className="transport-status mono" role="status">
                {error ? (
                  <span className="error-text">{error}</span>
                ) : rendering ? (
                  'rendering in your browser…'
                ) : playing ? (
                  'playing — press stop to end'
                ) : analysis && rendered ? (
                  `rendered in ${Math.round(rendered.ms)} ms · ${rendered.audio.duration.toFixed(2)} s · peak ${gainToDb(rendered.audio.peak).toFixed(1)} dBFS`
                ) : rendered ? (
                  'sound changed — press play or download to re-render'
                ) : (
                  'press play — synthesized in your browser, nothing uploaded'
                )}
              </div>
            </div>

            {analysis && rendered && fresh && (
              <div className="transport-meta mono">
                <span>{analysis.sampleRate / 1000} kHz</span>
                <span>·</span>
                <span>{analysis.duration.toFixed(2)} s</span>
                <span>·</span>
                <span>peak {analysis.peakDb.toFixed(1)} dBFS</span>
                <span>·</span>
                <span>rms {analysis.rmsDb.toFixed(1)} dBFS</span>
                <span>·</span>
                <span>crest {analysis.crestDb.toFixed(1)} dB</span>
                <span>·</span>
                <span>{eventCount} events</span>
              </div>
            )}
          </div>

          <div className="card movement-card">
            <div className="card-head">
              <h3 className="card-title">
                Movements <span className="count-badge">{def.articulations.length}</span>
              </h3>
              <p className="card-hint">
                Articulations change how the instrument is played. &ldquo;Auto&rdquo; follows each demo&rsquo;s own
                techniques; pick one to force it on every note.
              </p>
            </div>
            <div className="chip-row" role="group" aria-label="Articulation">
              <button
                type="button"
                className={`chip chip-btn ${sound.articulation === 'auto' ? 'is-active' : ''}`}
                onClick={() => setArticulation('auto')}
              >
                Auto
                {pattern.kind === 'demo' && demoArtIds.length > 0 && (
                  <span className="chip-sub">{demoArtIds.slice(0, 3).join(' · ')}</span>
                )}
              </button>
              {def.articulations.map((art) => (
                <button
                  key={art.id}
                  type="button"
                  className={`chip chip-btn ${sound.articulation === art.id ? 'is-active' : ''}`}
                  title={art.description ?? art.label ?? art.id}
                  onClick={() => setArticulation(art.id)}
                >
                  {art.label ?? art.id}
                </button>
              ))}
            </div>
            {activeArt ? (
              <p className="movement-desc">
                <strong>{activeArt.label ?? activeArt.id}</strong>
                {activeArt.description ? ` — ${activeArt.description}` : ''}
              </p>
            ) : (
              <p className="movement-desc movement-desc-dim">
                {pattern.kind === 'demo' && demoArtIds.length > 0
                  ? 'Following the demo\'s own movement choices. Selecting a movement above overrides them for this preview.'
                  : 'Using the instrument\'s default movement for every note. Pick another above to audition it.'}
              </p>
            )}
          </div>

          <div className="controls-grid">
            <div className="card params-card">
              <div className="card-head">
                <h3 className="card-title">
                  Variables <span className="count-badge">{def.params?.length ?? 0}</span>
                </h3>
                <p className="card-hint">
                  Drag to shape the sound. Highlighted variables differ from their default; the small arrow resets
                  one.
                </p>
              </div>
              <div className="params-list">
                {(def.params ?? []).map((spec) => (
                  <ParamControl
                    key={spec.key}
                    spec={spec}
                    value={resolvedParams[spec.key]}
                    onChange={(v) => setParam(spec.key, v)}
                  />
                ))}
                {(def.params ?? []).length === 0 && (
                  <p className="card-hint">This instrument has a fixed sound — try a different movement.</p>
                )}
              </div>
            </div>

            <div className="card env-card">
              <div className="card-head">
                <h3 className="card-title">Space</h3>
                <p className="card-hint">
                  One shared environment for the whole mix. Mix is the wet amount — the dry signal always stays full.
                </p>
              </div>
              <div className="env-select-row">
                <label htmlFor="env-select" className="field-label mono">
                  Environment
                </label>
                <select
                  id="env-select"
                  className="select"
                  value={sound.envId}
                  onChange={(e) => setEnvId(e.target.value)}
                >
                  {ENVIRONMENTS.map((env) => (
                    <option key={env.id} value={env.id}>
                      {env.name}
                    </option>
                  ))}
                </select>
              </div>
              {envDef && <p className="env-desc">{envDef.description}</p>}
              {envDef && envDef.id !== 'dry' ? (
                <div className="params-list env-params">
                  {(envDef.params ?? []).map((spec) => (
                    <ParamControl
                      key={spec.key}
                      spec={spec}
                      value={resolvedEnvParams[spec.key]}
                      onChange={(v) => setEnvParam(spec.key, v)}
                      compact
                    />
                  ))}
                </div>
              ) : (
                <p className="movement-desc movement-desc-dim">
                  Dry space: no processing, no tail. The instrument and its variables are all you hear.
                </p>
              )}
            </div>
          </div>

          <div className="card keys-card">
            <div className="card-head">
              <h3 className="card-title">Audition keys</h3>
              <p className="card-hint">
                C4–C6. Plays the current variables and movement dry, so single notes respond quickly. Click several
                keys to hear chords.
              </p>
            </div>
            <Keyboard onNote={handleNote} />
          </div>
        </section>

        {/* -------------------------------------------------------------- Aside */}
        <aside className="studio-aside" aria-label="Generated scripts">
          <div className="aside-sticky">
            <div className="script-head">
              <h3 className="card-title">Take it with you</h3>
              <p className="card-hint">
                Every tweak is already code. Copy it, download it, or hand it to your agent.
              </p>
            </div>
            <div className="script-tabs" role="tablist" aria-label="Script format">
              {SCRIPT_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={scriptTab === tab.id}
                  className={`script-tab ${scriptTab === tab.id ? 'is-active' : ''}`}
                  onClick={() => setScriptTab(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <CodeBlock code={scriptCode} title={scriptTitle} actions={scriptActions} className="script-code" wrap />
            <details className="script-notes">
              <summary>How do I use these?</summary>
              <ul>
                <li>
                  <strong>JSON</strong> — save as <code>song.json</code> and run{' '}
                  <code>npx -y instrum render song.json -o {scripts.wavName}</code>.
                </li>
                <li>
                  <strong>TypeScript</strong> — install <code>@instrum/core</code> + <code>@instrum/instruments</code>,
                  save as <code>{scripts.tsName}</code> and run <code>npx tsx {scripts.tsName}</code>.
                </li>
                <li>
                  <strong>CLI</strong> — paste into a terminal; it writes <code>song.json</code> and renders{' '}
                  {scripts.wavName}.
                </li>
                <li>
                  <strong>Agent prompt</strong> — paste into an agent with the Instrum skill installed.
                </li>
              </ul>
            </details>
            <button type="button" className="quote-prompt" onClick={() => setScriptTab('prompt')} title="Show the agent prompt">
              <span className="quote-icon">
                <Icon name="sparkle" size={15} />
              </span>
              <span className="quote-text">
                <span className="mono quote-label">ask your agent</span>
                {shortPrompt(def, sound.envId, pattern.name)}
              </span>
            </button>
            <p className="aside-fine mono">
              {built.envRef === 'dry' ? 'environment: dry' : typeof built.envRef === 'string' ? `environment: ${built.envRef}` : `environment: ${built.envRef.id} + ${Object.keys(built.envRef.params ?? {}).length} overrides`}
              {' · '}
              {Object.keys(built.paramOverrides).length} variable{Object.keys(built.paramOverrides).length === 1 ? '' : 's'} changed
            </p>
          </div>
        </aside>
      </div>
    </main>
  );
}
