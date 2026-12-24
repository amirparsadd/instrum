import { useEffect, useRef, useState } from 'react';
import { auditionStart } from '../lib/instrum';

const names = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const label = (n: number) => names[n % 12] + (Math.floor(n / 12) - 1);

export function Keyboard({
  instrument,
  onNote,
}: {
  instrument: string;
  onNote: (midi: number, velocity: number, room: boolean) => (() => void) | undefined;
}) {
  const [velocity, setVelocity] = useState(74);
  const [room, setRoom] = useState(true);
  const held = useRef(new Map<number, () => void>());
  const start = auditionStart(instrument);
  const notes = Array.from({ length: 25 }, (_, i) => start + i);
  const white = notes.filter((n) => !label(n).includes('♯'));
  const black = notes.filter((n) => !white.includes(n));
  const width = 100 / white.length;
  function release(id: number) {
    held.current.get(id)?.();
    held.current.delete(id);
  }
  useEffect(() => {
    const clear = () => {
      for (const id of held.current.keys()) release(id);
    };
    window.addEventListener('blur', clear);
    return () => {
      clear();
      window.removeEventListener('blur', clear);
    };
  }, [instrument]);
  function press(id: number, note: number, pressure = 0) {
    if (held.current.has(id)) return;
    const end = onNote(note, pressure || velocity / 100, room);
    if (end) held.current.set(id, end);
  }
  function key(n: number, dark: boolean) {
    const left = (white.filter((w) => w < n).length - 0.31) * width;
    return (
      <button
        key={n}
        type="button"
        className={dark ? 'key key-black' : 'key key-white'}
        style={{ touchAction: 'none', ...(dark ? { left: left + '%', width: width * 0.62 + '%' } : {}) }}
        aria-label={label(n)}
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          press(e.pointerId, n, e.pointerType === 'pen' ? e.pressure : 0);
        }}
        onLostPointerCapture={(e) => release(e.pointerId)}
        onPointerCancel={(e) => release(e.pointerId)}
        onPointerUp={(e) => release(e.pointerId)}
        onKeyDown={(e) => {
          if (e.key === ' ' || e.key === 'Enter') {
            e.preventDefault();
            if (!e.repeat) press(-n, n);
          }
        }}
        onKeyUp={() => release(-n)}
        onBlur={() => release(-n)}
        onClick={(e) => {
          if (!e.detail && !held.current.has(-n)) onNote(n, velocity / 100, room)?.();
        }}
      >
        {!dark && n % 12 === 0 && <span className="key-label">{label(n)}</span>}
      </button>
    );
  }
  return (
    <>
      <div className="audition-controls">
        <label>
          Touch{' '}
          <input
            aria-label="Velocity"
            type="range"
            min="15"
            max="100"
            value={velocity}
            onChange={(e) => setVelocity(Number(e.target.value))}
          />{' '}
          {velocity}%
        </label>
        <label>
          <input type="checkbox" checked={room} onChange={(e) => setRoom(e.target.checked)} /> Room
        </label>
      </div>
      <div className="keyboard" role="group" aria-label={label(start) + ' to ' + label(start + 24)}>
        <div className="keyboard-whites">{white.map((n) => key(n, false))}</div>
        {black.map((n) => key(n, true))}
      </div>
    </>
  );
}
