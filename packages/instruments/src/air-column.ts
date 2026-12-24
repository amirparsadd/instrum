import { clamp, type VoiceContext } from '@instrum/core';

// The previous note supplies energy only across a short, connected gesture.
// A long overlap is a separate polyphonic voice. Detached attacks reset it.
export function connection(ctx: VoiceContext): number {
  const prior = ctx.previousNote;
  if (!prior || prior.gap < -.08 || prior.gap > .055 || Math.abs(prior.note-ctx.note)>12) return 0;
  if (/stacc|pizz|spicc|stab|marcato|pluck|slap/.test(prior.articulation)) return 0;
  const joined = ctx.articulation === 'legato' || ctx.articulation === 'slur';
  if (!joined && !['arco','natural','sustained'].includes(ctx.articulation)) return 0;
  const remaining = Math.exp(-Math.max(0,prior.gap)/.021);
  return remaining * Math.sqrt(prior.velocity) * (joined ? 1 : .45);
}

// Jet/reed/lip pitch settles as the pressure locks onto a bore resonance.
// Store the same pressure curve for the radiation stage to use for timbre.
export function settleAirColumn(ctx: VoiceContext, inc: Float32Array, depth: number) {
  const { sampleRate: sr, rng, velocity } = ctx;
  const carry = connection(ctx);
  const approach = clamp((ctx.previousNote?.note ?? ctx.note)-ctx.note,-3,3);
  let offset = rng.range(-.012,.003)*depth*(1.25-.45*velocity)*(1-carry) + carry*approach*.008;
  const settle = Math.exp(-1/(sr*rng.range(.014,.047)*(1-.55*carry)));
  let drift = 0;
  let slope = 0;
  const span = Math.ceil(sr*.021);
  const pressure = new Float32Array(inc.length);
  const rise = .025 + depth*.018;
  let unfilled = 1-carry;
  const recharge = Math.exp(-1/(sr*rise));
  const drop = Math.exp(-1/(sr*.04));
  let vent = 1;
  for(let i=0;i<inc.length;i++) {
    if(i%span===0) slope=(rng.range(-1,1)-drift)/span;
    drift+=slope;
    if(i>ctx.gate*sr) vent*=drop;
    const flow = (1-unfilled)*vent;
    pressure[i]=flow*(1+.095*drift);
    inc[i]*=1+offset+.0014*depth*drift-.004*(1-vent);
    offset*=settle;
    unfilled*=recharge;
  }
  return pressure;
}

// Higher partials build after the air column speaks and fade first on release.
export function radiate(ctx: VoiceContext, tone: Float32Array, pressure: Float32Array) {
  const cutoff = clamp(ctx.frequency*1.65,330,2400);
  const alpha = 1-Math.exp(-2*Math.PI*cutoff/ctx.sampleRate);
  let low=0;
  for(let i=0;i<tone.length;i++){
    low+=alpha*(tone[i]-low);
    tone[i]=low+(tone[i]-low)*(.35+(.5+.25*ctx.velocity)*pressure[i]);
  }
}
