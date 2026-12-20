import React, { useId } from 'react';

/**
 * Accessible form field primitive.
 * Generates a collision-free ID with React useId() (unless an explicit id is provided),
 * associates a persistent <label htmlFor={id}> with its child input or textarea,
 * and links optional hint and error messages via aria-describedby.
 */
export default function FormField({
  id,
  label,
  hideLabel = false,
  hint,
  hintPosition = 'below',
  error,
  required = false,
  className = '',
  labelClassName = 'block label-micro opacity-60 mb-1',
  hintClassName = 'text-[10px] opacity-60 leading-relaxed mt-1',
  errorClassName = 'text-[11px] text-[#fca5a5] font-instrument mt-1',
  icon = null,
  children,
}) {
  const generatedId = useId();
  const fieldId = id || generatedId;
  const hintId = hint ? `${fieldId}-hint` : null;
  const errorId = error ? `${fieldId}-error` : null;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;

  const fieldProps = {
    id: fieldId,
    'aria-describedby': describedBy,
    'aria-invalid': error ? true : undefined,
    ...(required ? { required: true } : {}),
  };

  let control;
  if (typeof children === 'function') {
    control = children(fieldProps);
  } else if (React.isValidElement(children)) {
    const mergedDescribedBy =
      [children.props['aria-describedby'], describedBy].filter(Boolean).join(' ') || undefined;
    control = React.cloneElement(children, {
      id: fieldId,
      'aria-describedby': mergedDescribedBy,
      'aria-invalid': error ? true : children.props['aria-invalid'],
      ...(required ? { required: true } : {}),
    });
  } else {
    control = children;
  }

  const hintElement = hint ? (
    <p id={hintId} className={hintClassName}>
      {hint}
    </p>
  ) : null;

  return (
    <div className={className || undefined}>
      <label htmlFor={fieldId} className={hideLabel ? 'sr-only' : labelClassName}>
        {label}
      </label>
      {hintPosition === 'above' && hintElement}
      {icon ? (
        <div className="relative">
          {icon}
          {control}
        </div>
      ) : (
        control
      )}
      {hintPosition !== 'above' && hintElement}
      {error && (
        <p id={errorId} role="alert" className={errorClassName}>
          {error}
        </p>
      )}
    </div>
  );
}
