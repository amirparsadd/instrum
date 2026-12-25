import { Biquad, TAU, clamp, clamp01, type VoiceContext } from '@instrum-music/core';

// Damped normal modes. A triangular displacement at the pluck point gives
// sin(n*pi*x)/n²; the bridge senses slope, contributing another factor n.
export function renderString(c: VoiceContext, nylon: boolean): void {
  const { sampleRate: sr, rng, articulation: art, velocity: v } = c;
  if (!v) return;
  const dead = art === 'chuck' || art === 'slap';
  const mute = art === 'muted';
  const bell = art === 'harmonic' || art === 'chime';
  const legato = art === 'hammer' || art === 'pull' || art === 'slide';
  const f = clamp(c.frequency * (art === 'harmonic' ? 2 : 1), 25, sr * 0.41);
  const wound = c.p('string') ? c.p('string') >= 4 : f < 190;
  const prev = c.previousNote;
  const connected =
    prev && prev.params.string === c.p('string') && c.p('string') > 0
      ? clamp01(1 - Math.max(0, prev.gap) / 0.16) * prev.velocity
      : 0;
  const travel = prev ? Math.abs((Number(prev.params.fret) || 0) - c.p('fret')) : 0;
  const movement = connected * Math.min(1, travel / 5);
  // A re-articulation encounters a moving string. Less travel to the
  // release edge of the nail means a shorter contact and a sharper onset.
  const touch = clamp01(v + 0.13 * connected - 0.12 * movement);
  const bright = clamp01(c.p('brightness') + 0.44 * (touch - 0.6) + (art === 'pick' ? 0.22 : legato ? -0.16 : 0));
  const position = clamp(
    (0.37 - 0.3 * c.p('pickPosition')) * 2 ** ((bell ? 0 : c.p('fret')) / 24) +
      rng.range(-0.012, 0.012) +
      (wound ? 0.01 : -0.014),
    0.035,
    0.45
  );
  // For a touched node only every nth open-string partial survives. The
  // pluck position is measured against that shorter vibrating segment.
  const node = bell ? (c.p('fret') === 7 ? 3 : c.p('fret') === 5 ? 4 : 2) : 1;
  const coupling = Math.abs(Math.sin(Math.PI * node * position));
  const contactTime =
    (dead ? 0.001 : art === 'pick' ? 0.0016 : legato ? 0.0007 : 0.002 + 0.003 * (1 - touch)) * rng.range(0.87, 1.14);
  const nailWidth = (nylon ? 0.000052 : 0.000032) * (1.7 - bright) * (legato ? 1.8 : 1);
  const body = c.p('body');
  const release = mute || dead ? 0.012 : bell ? 0.065 : 0.032;
  const len = Math.min(c.samples, Math.ceil(sr * (c.gate + release * 8)));
  const bend = c.p('bendTo');
  const vibrato = c.p('vibrato');
  const raw = new Float32Array(Math.ceil(len * (2 ** (Math.max(0, bend) / 12) * 1.04)) + 2);
  const stiffness = (nylon ? 0.000022 : 0.000052) * (wound ? 0.56 : 1) * 2 ** (c.p('fret') / 9);
  const sustain = (2.1 + 6.7 * c.p('sustain')) * (220 / f) ** 0.28;
  const cutoff = (nylon ? 1700 : 2400) * (1 + 2.6 * bright) * (mute ? 0.42 : 1);
  // Approximate the mobility of the soundboard at the bridge. Strongly
  // coupled modes radiate more initially and give up energy sooner.
  const top = nylon
    ? [107, 195, 373, 508, 686, 932, 1273, 1840, 2500, 3320]
    : [98, 212, 318, 466, 733, 1018, 1510, 2020, 2810, 3690];
  const polarization = (wound ? 0.00054 : 0.00064) * (1 + c.p('fret') / 28);
  const damping = c.p('damping');
  for (let n = 1; n <= 64; n++) {
    const hz = f * n * Math.sqrt(1 + stiffness * (n * n - 1));
    if (hz > Math.min(14000, (sr * 0.45) / 2 ** (Math.max(0, bend) / 12))) break;
    const pluck = Math.sin(Math.PI * n * position) / (n * Math.sin(Math.PI * position));
    const shape = bell
      ? Math.sin(Math.PI * node * n * position) / (n ** 1.16 * Math.max(.45, coupling))
      : pluck;
    const edge = 1 / Math.sqrt(1 + (TAU * hz * nailWidth) ** 2);
    const mobility = top.reduce((sum, res, i) => sum + 1 / (1 + ((hz / res - 1) * (i < 4 ? 21 : 12)) ** 2), 0);
    const radiation = 0.64 + body * (0.45 * mobility + 0.27 * Math.min(1, hz / 1500));
    const fundamental = 1 + (wound ? 0.52 : 1.2) * Math.min(1, f / 320);
    const bridge = n === 1 ? fundamental : 0.52 + 1.14 * Math.min(1, hz / 2460) ** 2;
    const level = (shape * radiation * edge * bridge) / (1 + (hz / cutoff) ** 2);
    const loss = dead ? 122 : mute ? 21 : 6.91 / sustain;
    const rate = loss + (0.34 + damping * 0.96) * (hz / 1550) ** 1.96 + (n - 1) * 0.056 + 0.72 * mobility * body;
    // Two polarizations exchange energy at slightly different frequencies.
    for (const secondary of [false, true]) {
      const w = (TAU * hz * (secondary ? 1 + polarization : 1)) / sr;
      const r = Math.exp((-rate * (secondary ? 0.61 : 1.04)) / sr);
      const a = 2 * r * Math.cos(w),
        b = r * r;
      const phase = -Math.atan(TAU * hz * nailWidth) + rng.range(-0.22, 0.22) + (secondary ? -0.8 : 0);
      const gain = level * (secondary ? 0.19 : 0.82);
      let y = gain * Math.cos(phase),
        prev = (gain * Math.cos(phase - w)) / r;
      const end = Math.min(raw.length, Math.ceil((11 * sr) / rate));
      for (let i = 0; i < end; i++) {
        raw[i] += y;
        const next = a * y - b * prev;
        prev = y;
        y = next;
      }
    }
  }

  // The portion behind a fretted note rings until the hand absorbs it.
  // At a harmonic, non-node partials of the open string die at the touch.
  const fretNumber = c.p('fret');
  const behind = bell
    ? f / node
    : fretNumber > 0
    ? f / (2 ** (fretNumber / 12) - 1)
    : 0;
  if (behind > 0 && !dead) {
    for (let n = 1; n < 10 && behind * n < (sr * 0.38) / 2 ** (Math.max(0, bend) / 12); n++) {
      const w = (TAU * behind * n) / sr;
      const r = Math.exp((-(bell ? 50 : 118) * Math.sqrt(n)) / sr);
      const a = 2 * r * Math.cos(w);
      let y = 0,
        prev = (-(bell ? 0.29 : 0.17) * Math.sin(w)) / n;
      for (let j = 0; j < Math.min(raw.length, 0.12 * sr); j++) {
        raw[j] += y;
        const next = a * y - r * r * prev;
        prev = y;
        y = next;
      }
    }
  }

  // A finite contact excites a short, bright rake across the modes.
  // High modes lose this extra energy as the string clears the frets.
  const rasp = new Biquad(sr, 'bandpass', wound ? 2350 : 3550, 1.1);
  const nail = new Biquad(sr, 'bandpass', 2050 + 2400 * bright, 1.1);
  const fret = new Biquad(sr, 'bandpass', wound ? 1470 : 2680, 3.2);
  const scrape = new Biquad(sr, 'bandpass', wound ? 2750 : 4100, 2.4);
  // Back plate motion lags the bridge and loads the top through the cavity.
  const back = new Biquad(sr, 'bandpass', nylon ? 220 : 237, 9);
  let backMotion = 0;
  const modes = top.map((hz, i) => new Biquad(sr, 'bandpass', hz, 14 + 2.6 * i));
  const rumble = new Biquad(sr, 'highpass', 67, 0.72);
  const noise = c.p('pickNoise');
  const glide = Math.min(0.09, c.gate * 0.48);
  const speed = rng.range(4.6, 5.9);
  const attack = Math.max(0.00016, nailWidth * 9);
  const tension = (wound ? 13 : 9) * touch * touch * (bell ? 0.35 : 1);
  let index = 0;
  let previous = 0;
  for (let i = 0; i < len; i++) {
    const t = i / sr;
    const age = t - contactTime;
    let string = 0;
    if (age >= 0) {
      const j = Math.floor(index);
      const u = clamp01((t - c.gate + glide) / Math.max(0.0001, glide));
      const cents =
        tension * Math.exp(-age / 0.031) + vibrato * 17 * Math.sin(TAU * speed * age) * clamp01((age - 0.05) * 6);
      string = (raw[j] + (raw[j + 1] - raw[j]) * (index - j)) * (1 - Math.exp(-age / attack));
      index += 2 ** ((cents / 100 + bend * u * u * (3 - 2 * u)) / 12);
    }
    const releaseTime = t - c.gate;
    const stop = Math.exp(-Math.max(0, releaseTime) / release);
    // Contact forces excite the same top as the string. Finger friction
    // starts before release. Wound basses scrape during changes of position.
    let contact = 0;
    if (age < 0.08) {
      const rough = rng.range(-1, 1);
      const loading = age < 0 ? Math.sin((Math.PI * t) / contactTime) : 0;
      const snap = age >= 0 ? Math.exp(-age / 0.0035) : 0;
      const slide = movement * (wound ? 0.7 : 0.18) * Math.sin(Math.PI * clamp01(t / 0.044));
      contact = nail.process(rough * (loading * 0.5 + snap) * (legato ? 0.13 : dead ? 2.6 : 1.08));
      contact += scrape.process(rough * slide);
      contact += fret.process(rough * snap) * (legato ? 1.1 : 0.22 + movement);
      contact += loading * (dead ? 1.8 : legato ? 0.4 : 0.62);
      if (!bell && !dead && age > 0) {
        const pressure = clamp01((Math.abs(string) - 0.52) / 0.38);
        contact += fret.process(pressure * rough) * touch ** 2 * 1.35 * Math.exp(-age / 0.027);
      }
    }
    if (releaseTime > 0 && releaseTime < 0.024 && !bell && !dead) {
      contact += fret.process(rng.range(-1, 1)) * 0.24 * Math.sin((Math.PI * releaseTime) / 0.024);
    }
    const dry = string * stop * (dead ? 0.065 : 1);
    // The bridge and top convert changing force into radiation. Filter the
    // string velocity as well as displacement so a hard attack has bite.
    const delta = ((dry - previous) * sr) / 12500;
    previous = dry;
    const bark =
      age < 0.1 ? rasp.process(delta) * Math.exp(-Math.max(0, age) / 0.018) * touch * (legato ? 0.17 : 1.7) : 0;
    const x = dry * 0.74 + delta * (0.16 + 0.31 * bright) + noise * contact * 1.73 + bark;
    let soundboard = 0;
    for (const mode of modes) soundboard += mode.process(x - .08*body*backMotion);
    backMotion = back.process(soundboard);
    soundboard += .22*backMotion;
    c.work[i] = rumble.process(x + body * soundboard * 1.36) * Math.min(1, (len - 1 - i) / (0.008 * sr));
  }
  c.mix(c.work, { length: len, gain: 0.225 * v ** 1.25 * (bell ? (0.53 + 0.35 * coupling) : legato ? 0.72 + 0.22 * connected : 1) });
}
