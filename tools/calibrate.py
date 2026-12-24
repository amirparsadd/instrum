# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy>=1.26", "scipy>=1.12"]
# ///
"""Fit exposed instrument controls to local isolated-note WAVs. Nothing is uploaded."""
import argparse
import base64
import json
import random
import subprocess
from pathlib import Path

import numpy as np
from scipy.io import wavfile
from scipy.signal import find_peaks, resample_poly

SR = 32000


def load(path):
    rate, x = wavfile.read(path)
    if x.dtype == np.uint8:
        x = x.astype(float) - 128
    x = x.astype(float)
    if x.ndim > 1:
        x = x.mean(axis=1)
    return resample_poly(x, SR, rate)


def align(x):
    if not len(x) or not np.isfinite(x).all() or np.max(abs(x)) < 1e-8:
        raise ValueError("Silent or invalid recording")
    x = x / np.max(abs(x))
    return x[np.argmax(abs(x) > .016):]


def db(x):
    return 20 * np.log10(np.maximum(x, 1e-5))


def features(samples, note, gate):
    x = align(samples)
    length = int(SR * (min(gate, 3) + .5))
    x = np.pad(x[:length], (0, max(0, length-len(x))))
    env = np.sqrt(np.mean(x[:len(x)//160*160].reshape(-1, 160)**2, axis=1))
    attack = 5 * np.argmax(env >= .8 * env.max())
    frames = np.lib.stride_tricks.sliding_window_view(x, 3200)[::640]
    spectrum = abs(np.fft.rfft(frames*np.hanning(3200), 8192))
    freq = np.fft.rfftfreq(8192, 1/SR)
    f0 = 440 * 2**((note-69)/12)
    bands = np.arange(1, 13)*f0
    partials = np.array([spectrum[:, abs(freq-f)<min(.42*f0, max(10, .032*f))].max(axis=1)
                         for f in bands if f < 15000])
    if not len(partials):
        raise ValueError("Pitch outside analysis range")
    active = spectrum.max(axis=1) > spectrum.max()*.08
    peaks = find_peaks(spectrum.mean(axis=0))[0]
    strongest = peaks[np.argsort(spectrum.mean(axis=0)[peaks])[-6:][::-1]]
    # Estimate pitch modulation from the strongest partial in the first few bands.
    k = np.argmax(partials[:4].mean(axis=1))
    region = abs(freq-bands[k]) < min(f0*.4, bands[k]*.06)
    indices = np.flatnonzero(region)[spectrum[:, region].argmax(axis=1)]
    center = np.maximum(1,indices)
    a,b,c = (db(spectrum[np.arange(len(frames)),center+j]) for j in (-1,0,1))
    offset = np.clip(.5*(a-c)/np.minimum(a-2*b+c,-1e-8),-.5,.5)
    cents = 1200*np.log2((center+offset)*SR/8192/bands[k])
    pitch = cents[active]
    noise = np.exp(np.mean(np.log(spectrum[active]+1e-10),axis=1))/(spectrum[active].mean(axis=1)+1e-10)
    # Fixed time bins include releases. The spectral envelope also works for unpitched hits.
    octaves = np.array([np.linalg.norm(spectrum[:,(freq>=f)&(freq<2*f)],axis=1)
                        for f in [32,64,128,256,512,1024,2048,4096,8192]])
    def relative(values):
        return np.maximum(-60,db(values/np.maximum(values.max(),1e-10)))
    harmonics = relative(partials)
    metrics = dict(attack_ms=int(attack), peaks_hz=freq[strongest].round(1).tolist(),
                   partials_db=harmonics.max(axis=1).round(1).tolist(),
                   partial_decay_db=(harmonics[:,min(len(frames)-1,15)]-harmonics[:,0]).round(1).tolist(),
                   flatness=float(noise.mean()), pitch_spread_cents=float(np.std(pitch)))
    return metrics, [relative(env), relative(octaves), harmonics,
                     np.array([attack/15, 100*noise.mean(), min(50,np.std(pitch))])]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('manifest',type=Path)
    parser.add_argument('--blind',type=Path,help='New directory for randomly ordered, RMS-matched pairs')
    args = parser.parse_args()
    spec = json.loads(args.manifest.read_text())
    rows, instrument = spec['references'], spec['instrument']
    if not rows:
        raise ValueError('Provide at least one recording')
    for row in rows:
        if not (21<=row['note']<=108 and 0<row['velocity']<=1 and .05<=row['durationSec']<=10):
            raise ValueError('Check note, velocity and gate')
    refs = [features(load(args.manifest.parent/r['file']),r['note'],r['durationSec']) for r in rows]
    bridge = Path(__file__).resolve().parents[1]/'packages/instruments/scripts/probe.mjs'
    with subprocess.Popen(['node',bridge],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as proc:
        def request(**data):
            print(json.dumps(dict(data,instrument=instrument)),file=proc.stdin,flush=True)
            result = proc.stdout.readline()
            if not result:
                raise RuntimeError('Probe failed. Build the libraries first.')
            return result
        controls = {p['key']:p for p in json.loads(request())}
        params = {name:controls[name]['default'] for name in spec['fit']}
        def evaluate(settings):
            errors, clips, reports = [], [], []
            for row, (_,target) in zip(rows,refs):
                data = request(**row,params=settings)
                clip = np.frombuffer(base64.b64decode(data),dtype='<f4')
                metrics, measured = features(clip,row['note'],row['durationSec'])
                errors.append(float(np.mean([np.mean(abs(a-b)) for a,b in zip(target,measured)])))
                clips.append(clip)
                reports.append(metrics)
            return float(np.mean(errors)), clips, reports
        baseline = best = evaluate(params)
        for fraction in (.25,.1,.04):
            for name in params:
                p, center = controls[name], params[name]
                step = p.get('step',.01)
                for direction in (-1,1):
                    raw = center+direction*fraction*(p['max']-p['min'])
                    value = p['min']+round((raw-p['min'])/step)*step
                    trial = {**params,name:round(max(p['min'],min(value,p['max'])),6)}
                    candidate = evaluate(trial)
                    if candidate[0]<best[0]:
                        best,params = candidate,trial
        proc.stdin.close()
    print(json.dumps(dict(instrument=instrument,params=params,baseline=baseline[0],loss=best[0],
                          reference=[r[0] for r in refs],fitted=best[2]),indent=2))
    if args.blind:
        args.blind.mkdir(parents=True,exist_ok=False)
        key = {}
        for i,(before,after) in enumerate(zip(baseline[1],best[1])):
            pair = [('default',before),('fitted',after)]
            random.SystemRandom().shuffle(pair)
            for letter,(name,clip) in zip('AB',pair):
                file = f'{i+1}-{letter}.wav'
                key[file] = name
                active = clip[abs(clip)>np.max(abs(clip))*.01]
                scale = min(.08/np.sqrt(np.mean(active**2)),.98/np.max(abs(clip)))
                wavfile.write(args.blind/file,SR,(clip*scale*32767).astype('<i2'))
        (args.blind/'answer-key.json').write_text(json.dumps(key,indent=2))


if __name__ == '__main__':
    main()
