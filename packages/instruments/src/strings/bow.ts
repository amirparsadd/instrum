import { Biquad, type VoiceContext } from '@instrum/core';
import { connection } from '../air-column';

// A moving bow changes the balance of the slip pulse against the slower
// sticking portion of the waveform. Both stereo channels share the stroke.
export function bowStroke(ctx: VoiceContext, left: Float32Array, right: Float32Array) {
  const sr = ctx.sampleRate;
  const carry = connection(ctx);
  const pivot = Math.max(350, Math.min(2800, ctx.frequency*3));
  const l = new Biquad(sr,'lowpass',pivot,.63);
  const r = new Biquad(sr,'lowpass',pivot,.63);
  const close = Math.exp(-1/(sr*.037));
  let pressure = .68*carry;
  const strike = 1-Math.exp(-1/(sr*(.048-.033*ctx.velocity)));
  for(let i=0;i<left.length;i++){
    const t=i/sr;
    const target=.72+.43*ctx.velocity-.18*Math.min(1,t/ctx.gate);
    if(t<ctx.gate) pressure+=(target-pressure)*strike;
    else pressure*=close;
    const a=l.process(left[i]), b=r.process(right[i]);
    const bite=.55 + .52*pressure;
    left[i]=a+(left[i]-a)*bite;
    right[i]=b+(right[i]-b)*bite;
  }
}
