import React, { useId } from 'react';

/**
 * Accessible native range slider primitive.
 * Generates a collision-free ID with React useId() (unless an explicit id is provided),
 * associates a programmatic <label htmlFor={id}> (visible or sr-only for compact toolbars),
 * links optional hint text via aria-describedby, and maps formatValue to aria-valuetext.
 */
export default function PrecisionSlider({
  id,
  label,
  hint,
  icon = null,
  value,
  min,
  max,
  step,
  onChange,
  formatValue,
  valueText,
  hideLabel = false,
  showValue = true,
  className = '',
  headerClassName = 'flex justify-between items-baseline mb-1',
  labelClassName = 'text-[11px] font-medium',
  valueClassName = 'font-instrument text-[10px] opacity-75',
  inputClassName = 'precision-slider',
  disabled = false,
  ...rest
}) {
  const generatedId = useId();
  const inputId = id || generatedId;
  const hintId = hint ? `${inputId}-hint` : undefined;

  const numericValue = Number(value ?? 0);
  const formattedValue = formatValue ? formatValue(numericValue) : undefined;
  const ariaValueText = valueText ?? formattedValue;

  const describedBy = [rest['aria-describedby'], hintId].filter(Boolean).join(' ') || undefined;

  const inputElement = (
    <input
      {...rest}
      id={inputId}
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={onChange}
      disabled={disabled}
      aria-valuetext={ariaValueText}
      aria-describedby={describedBy}
      className={inputClassName}
    />
  );

  if (hideLabel) {
    if (className) {
      return (
        <div className={className}>
          <label htmlFor={inputId} className="sr-only">
            {label}
          </label>
          {inputElement}
        </div>
      );
    }
    return (
      <>
        <label htmlFor={inputId} className="sr-only">
          {label}
        </label>
        {inputElement}
      </>
    );
  }

  return (
    <div className={className || undefined}>
      <div className={headerClassName}>
        <div>
          <label htmlFor={inputId} className={labelClassName}>
            {icon}
            {label}
          </label>
          {hint && (
            <p id={hintId} className="text-[10px] opacity-50 leading-tight">
              {hint}
            </p>
          )}
        </div>
        {showValue && formattedValue !== undefined && (
          <span className={valueClassName} aria-hidden="true">
            {formattedValue}
          </span>
        )}
      </div>
      {inputElement}
    </div>
  );
}
