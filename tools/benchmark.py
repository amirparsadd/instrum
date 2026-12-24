# /// script
# dependencies = ["numpy", "scipy", "soundfile"]
# ///
"""Measure the first 800 ms of isolated attacks against instrument defaults."""
import argparse, base64, hashlib, json, subprocess
from urllib.request import Request, urlopen
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import soundfile as sf
from scipy.signal import resample_poly
from calibrate import SR, align, db

ROOT = Path(__file__).resolve().parents[1]
FREQ = np.fft.rfftfreq(2048, 1/SR)
BINS = np.searchsorted(FREQ, np.geomspace(32, 14000, 30))
BINS = np.unique(BINS)


def measure(x, length):
    x = align(x)[:length]
    x = np.pad(x, (0, length-len(x)))
    windows = np.lib.stride_tricks.sliding_window_view(x,2048)[::512]
    power = abs(np.fft.rfft(windows*np.hanning(2048)))**2
    bands = np.sqrt(np.add.reduceat(power, BINS, axis=1))
    envelope = np.sqrt((x.reshape(-1,320)**2).mean(axis=1))
    def relative(a):
        return np.maximum(-55,db(a/max(1e-8,a.max())))
    return relative(bands), relative(envelope)


def distance(x,y):
    spectrum, dynamics = [np.mean(abs(a-b)) for a,b in zip(x,y)]
    return float(.75*spectrum + .25*dynamics)


def reference(row):
    path = (args.cache / row['file']).resolve()
    if not path.is_relative_to(args.cache.resolve()):
        raise ValueError(path)
    if not path.exists() and args.download:
        if not row['url'].startswith('https://'):
            raise ValueError(row['url'])
        request = Request(row['url'], headers={'Range': 'bytes=0-699999'})
        with urlopen(request, timeout=90) as response:
            data = response.read(700000)
        if hashlib.sha256(data).hexdigest() != row['sha256']:
            raise ValueError(f'Unexpected recording: {path}')
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    with path.open('rb') as f:
        if hashlib.sha256(f.read(700000)).hexdigest() != row['sha256']:
            raise ValueError(f'Incorrect recording: {path}')
    return path


def fit(item):
    instrument, spec = item
    rows = spec['notes']
    sources = {split: {r['sha256'] for r in rows if r['split'] == split}
               for split in ('fit', 'check')}
    if not all(sources.values()) or sources['fit'] & sources['check']:
        raise ValueError(f'{instrument}: need distinct fitting and validation files')
    targets = []
    lengths = []
    for row in rows:
        with sf.SoundFile(reference(row)) as f:
            if row.get("offsetSec"):
                f.read(round(f.samplerate * row["offsetSec"]))
            x = f.read(int(f.samplerate*2.5),always_2d=True).mean(axis=1)
            audio = resample_poly(x, SR, f.samplerate)
            # Ignore missing tails instead of treating a cut-off file as silence.
            length = min(int(.8*SR), len(align(audio))) // 320 * 320
            if length < 2048:
                raise ValueError(f"Too little audio in {row['file']}")
            lengths.append(length)
            targets.append(measure(audio, length))
    with subprocess.Popen(['node', ROOT/'packages/instruments/scripts/probe.mjs'],
            stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as proc:
        def request(**data):
            print(json.dumps(dict(data,instrument=instrument)),file=proc.stdin,flush=True)
            result = proc.stdout.readline()
            if not result: raise RuntimeError(instrument)
            return result
        controls = {p['key']:p for p in json.loads(request())}
        defaults = spec['baseline']
        def score(settings, indices):
            errors=[]
            for i in indices:
                row=rows[i]
                raw=request(note=row['note'],velocity=row['velocity'],articulation=row.get('articulation'),
                            durationSec=1,params=settings)
                errors.append(distance(measure(np.frombuffer(base64.b64decode(raw),dtype='<f4'), lengths[i]),targets[i]))
            return float(np.mean(errors))
        train = [i for i,r in enumerate(rows) if r['split']=='fit']
        held = [i for i,r in enumerate(rows) if r['split']=='check']
        base = score(defaults,train)
        best, settings = base, defaults.copy()
        for name in spec['fit']:
            p=controls[name]
            step=p.get('step',.01)
            center=settings[name]
            for sign in (-1,1):
                delta = step*round(.16*(p['max']-p['min'])/step)
                if name == 'cutoff' and p['min'] > 1:
                    # Frequency controls in Hz need proportional steps.
                    delta = step*round(.35*center/step)
                val = round(max(p['min'],min(p['max'],center+sign*delta)),6)
                trial={**settings,name:val}
                error=score(trial,train)
                if error<best-.005:
                    best,settings=error,trial
        before=score(defaults,held)
        after=score(settings,held)
        accepted = after < before*.99 and best < base*.99
        if args.verify:
            expected = settings if accepted else defaults
            if any(controls[k]['default'] != v for k,v in expected.items()):
                raise ValueError(f'{instrument}: defaults do not match selection')
            if abs(score({}, held) - score(expected, held)) > 1e-6:
                raise ValueError(f'{instrument}: rendering without overrides differs')
        proc.stdin.close()
    result=dict(original=defaults,candidate=settings,fit=[base,best],check=[before,after],
                accepted=accepted)
    (args.output/(instrument+'.json')).write_text(json.dumps(result,indent=2))
    print(instrument,len(rows),round(100*(1-after/before),1),result['accepted'],flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('manifest',type=Path)
    parser.add_argument('cache',type=Path)
    parser.add_argument('output',type=Path)
    parser.add_argument('--jobs',type=int,default=3)
    parser.add_argument('--download', action='store_true', help='Fetch missing reference prefixes')
    parser.add_argument('--verify', action='store_true', help='Check built defaults against selected settings')
    args=parser.parse_args()
    args.output.mkdir(exist_ok=True,parents=True)
    spec=json.loads(args.manifest.read_text())
    with ThreadPoolExecutor(args.jobs) as pool:
        list(pool.map(fit,spec.items()))
