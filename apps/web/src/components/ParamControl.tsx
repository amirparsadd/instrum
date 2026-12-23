import { isDefaultValue } from '../lib/patterns';
import { clamp, type ParamSpec, type ParamValue } from '../lib/instrum';
import { Icon } from './Icon';

function formatValue(spec: Extract<ParamSpec, { min: number }>, value: number): string {
  const span = spec.max - spec.min;
  let text: string;
  if (spec.max <= 1 && spec.min >= 0 && spec.unit === undefined) text = value.toFixed(2);
  else if (span <= 1) text = value.toFixed(2);
  else if (span <= 20) text = (Math.round(value * 100) / 100).toString();
  else text = Math.round(value).toString();
  return spec.unit ? `${text} ${spec.unit}` : text;
}

export function ParamControl({
  spec,
  value,
  onChange,
  compact = false,
}: {
  spec: ParamSpec;
  value: ParamValue | undefined;
  onChange: (next: ParamValue) => void;
  compact?: boolean;
}) {
  const current = value ?? spec.default;
  const changed = !isDefaultValue(current, spec.default);
  const reset = (): void => onChange(spec.default);

  if (spec.type === 'enum') {
    const selected = typeof current === 'string' ? current : spec.default;
    return (
      <div className={`param param-enum ${compact ? 'is-compact' : ''}`}>
        <div className="param-head">
          <span className="param-label" title={spec.description}>
            {spec.label ?? spec.key}
          </span>
          {changed && (
            <button type="button" className="param-reset" onClick={reset} title="Reset to default" aria-label="Reset to default">
              <Icon name="refresh" size={12} />
            </button>
          )}
        </div>
        <div className="segmented" role="group" aria-label={spec.label ?? spec.key}>
          {spec.options.map((option) => (
            <button
              key={option}
              type="button"
              className={`segmented-item ${option === selected ? 'is-active' : ''}`}
              aria-pressed={option === selected}
              onClick={() => onChange(option)}
            >
              {option}
            </button>
          ))}
        </div>
        {spec.description && !compact && <p className="param-desc">{spec.description}</p>}
      </div>
    );
  }

  if (spec.type === 'boolean') {
    const on = typeof current === 'boolean' ? current : spec.default;
    return (
      <div className={`param param-toggle ${compact ? 'is-compact' : ''}`}>
        <div className="param-head">
          <span className="param-label" title={spec.description}>
            {spec.label ?? spec.key}
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={on}
            aria-label={spec.label ?? spec.key}
            className={`switch ${on ? 'is-on' : ''}`}
            onClick={() => onChange(!on)}
          >
            <span className="switch-thumb" />
          </button>
        </div>
        {spec.description && !compact && <p className="param-desc">{spec.description}</p>}
      </div>
    );
  }

  const numeric = typeof current === 'number' && Number.isFinite(current) ? current : spec.default;
  const step = spec.step ?? (spec.max - spec.min) / 100;
  const percent = ((clamp(numeric, spec.min, spec.max) - spec.min) / (spec.max - spec.min || 1)) * 100;
  return (
    <div className={`param param-number ${compact ? 'is-compact' : ''} ${changed ? 'is-changed' : ''}`}>
      <div className="param-head">
        <label className="param-label" htmlFor={`param-${spec.key}`} title={spec.description}>
          {spec.label ?? spec.key}
        </label>
        <div className="param-value-wrap">
          {changed && (
            <button type="button" className="param-reset" onClick={reset} title="Reset to default" aria-label="Reset to default">
              <Icon name="refresh" size={12} />
            </button>
          )}
          <output className="param-value" htmlFor={`param-${spec.key}`}>
            {formatValue(spec, numeric)}
          </output>
        </div>
      </div>
      <input
        id={`param-${spec.key}`}
        className="slider"
        type="range"
        min={spec.min}
        max={spec.max}
        step={step}
        value={numeric}
        style={{ ['--fill' as string]: `${percent}%` }}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-valuetext={formatValue(spec, numeric)}
      />
      {spec.description && !compact && <p className="param-desc">{spec.description}</p>}
    </div>
  );
}
