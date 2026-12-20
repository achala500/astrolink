import React from 'react';

export default function AccessibleFileTrigger({
  id,
  accept,
  multiple = false,
  ariaLabel,
  onFilesSelected,
  isCrimson = false,
  className = '',
  children,
}) {
  const focusRingClass = isCrimson
    ? 'focus-within:ring-2 focus-within:ring-red-500 focus-within:ring-offset-2 focus-within:ring-offset-black focus-within:border-red-500'
    : 'focus-within:ring-2 focus-within:ring-[#E5A93C] focus-within:ring-offset-2 focus-within:ring-offset-black focus-within:border-[#E5A93C]';

  return (
    <label
      htmlFor={id}
      className={`relative cursor-pointer transition-all ${focusRingClass} ${className}`}
    >
      {children}
      <input
        id={id}
        type="file"
        multiple={multiple}
        accept={accept}
        aria-label={ariaLabel}
        className="sr-only"
        onChange={(e) => {
          if (e.target.files?.length && onFilesSelected) {
            onFilesSelected(e.target.files);
          }
          e.target.value = '';
        }}
      />
    </label>
  );
}
