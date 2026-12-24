import { clamp } from '../lib/instrum';

const BLACK_PCS = new Set([1, 3, 6, 8, 10]);
const NOTE_LABELS: Record<number, string> = { 60: 'C4', 72: 'C5', 84: 'C6' };

const NOTES: number[] = [];
for (let n = 60; n <= 84; n++) NOTES.push(n);
const WHITE_NOTES = NOTES.filter((n) => !BLACK_PCS.has(n % 12));
const BLACK_NOTES = NOTES.filter((n) => BLACK_PCS.has(n % 12));

/**
 * Two-octave on-screen keyboard (C4–C6) for auditioning the selected
 * instrument with the current variables, articulation and no reverb (fast).
 */
export function Keyboard({ onNote, disabled = false }: { onNote: (midi: number) => void; disabled?: boolean }) {
  const whiteWidth = 100 / WHITE_NOTES.length;
  const blackWidth = whiteWidth * 0.62;
  return (
    <div className={`keyboard ${disabled ? 'is-disabled' : ''}`} role="group" aria-label="Audition keys C4 to C6">
      <div className="keyboard-whites">
        {WHITE_NOTES.map((note) => (
          <button
            key={note}
            type="button"
            className="key key-white"
            aria-label={`Note ${NOTE_LABELS[note] ?? note}`}
            disabled={disabled}
            onClick={(e) => {
              if (e.detail === 0) onNote(note);
            }}
            onPointerDown={(e) => {
              e.preventDefault();
              onNote(note);
            }}
          >
            {NOTE_LABELS[note] && <span className="key-label">{NOTE_LABELS[note]}</span>}
          </button>
        ))}
      </div>
      {BLACK_NOTES.map((note) => {
        const whitesBefore = WHITE_NOTES.filter((w) => w < note).length;
        const left = clamp(whitesBefore * whiteWidth - blackWidth / 2, 0, 100 - blackWidth);
        return (
          <button
            key={note}
            type="button"
            className="key key-black"
            style={{ left: `${left}%`, width: `${blackWidth}%` }}
            aria-label={`Note ${note}`}
            disabled={disabled}
            onClick={(e) => {
              if (e.detail === 0) onNote(note);
            }}
            onPointerDown={(e) => {
              e.preventDefault();
              onNote(note);
            }}
          />
        );
      })}
    </div>
  );
}
