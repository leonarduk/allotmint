type SliderControlProps = {
  id: string;
  label: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  onChange: (value: number) => void;
  formatValue?: (value: number) => string;
  getValueText?: (value: number) => string;
  marks?: Array<{ value: number; label: string }>;
  helper?: string;
  /** True when something else sets the value, so the slider only reports it. */
  disabled?: boolean;
};

export function SliderControl({
  id,
  label,
  min,
  max,
  step = 1,
  value,
  onChange,
  formatValue,
  getValueText,
  marks,
  helper,
  disabled = false,
}: SliderControlProps) {
  const descriptionId = helper ? `${id}-description` : undefined;
  const displayValue = formatValue ? formatValue(value) : String(value);
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <label
          className="text-sm font-medium text-[var(--surface-muted-color)]"
          htmlFor={id}
        >
          {label}
        </label>
        <span className="text-sm font-semibold text-[var(--surface-card-color)]">
          {displayValue}
        </span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        disabled={disabled}
        className="w-full accent-blue-600 disabled:opacity-60"
        aria-valuetext={getValueText ? getValueText(value) : undefined}
        aria-describedby={descriptionId}
      />
      {marks && marks.length > 0 && (
        <div className="flex justify-between text-xs text-[var(--surface-muted-color)]">
          {marks.map((mark) => (
            <span key={`${id}-${mark.value}`}>{mark.label}</span>
          ))}
        </div>
      )}
      {helper && (
        <p
          id={descriptionId}
          className="text-xs text-[var(--surface-muted-color)]"
        >
          {helper}
        </p>
      )}
    </div>
  );
}
