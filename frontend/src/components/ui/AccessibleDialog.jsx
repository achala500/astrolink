import React, { useCallback, useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useFocusTrap } from './useFocusTrap';

// Module-level stack of open dialogs so nested overlays (e.g. FeedbackSheet lightbox)
// handle Escape, inert state, and focus trapping one layer at a time.
const dialogStack = [];

function getAppRoot() {
  if (typeof document === 'undefined') return null;
  return document.getElementById('root');
}

function setElementInert(element, inert) {
  if (!element) return;
  if ('inert' in element) {
    element.inert = inert;
  }
  if (inert) {
    element.setAttribute('aria-hidden', 'true');
  } else {
    element.removeAttribute('aria-hidden');
  }
}

function syncInertState() {
  const root = getAppRoot();
  const hasOpenDialogs = dialogStack.length > 0;
  setElementInert(root, hasOpenDialogs);

  const topIndex = dialogStack.length - 1;
  dialogStack.forEach((entry, index) => {
    const portalEl = entry.getPortalElement();
    setElementInert(portalEl, index !== topIndex);
  });
}

function pushDialog(entry) {
  const existingIndex = dialogStack.findIndex((item) => item.id === entry.id);
  if (existingIndex !== -1) {
    dialogStack.splice(existingIndex, 1);
  }
  dialogStack.push(entry);
  syncInertState();
}

function popDialog(id) {
  const index = dialogStack.findIndex((item) => item.id === id);
  if (index !== -1) {
    dialogStack.splice(index, 1);
  }
  syncInertState();
}

function isDialogTopmost(id) {
  return dialogStack.length > 0 && dialogStack[dialogStack.length - 1].id === id;
}

export function AccessibleDialog({
  isOpen,
  onClose,
  title,
  isCrimson = false,
  closeOnBackdropClick = true,
  initialFocusRef = null,
  backdropClassName = 'fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md',
  panelClassName = '',
  children,
}) {
  const dialogId = useId();
  const titleId = useId();
  const portalRef = useRef(null);
  const panelRef = useRef(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const checkIsTopmost = useCallback(() => isDialogTopmost(dialogId), [dialogId]);

  // Register on the dialog stack and manage `#root` + parent-dialog `inert` state.
  // Declared BEFORE `useFocusTrap` so cleanup un-inerts the background / parent dialog
  // synchronously before `useFocusTrap` restores focus to the trigger element.
  useEffect(() => {
    if (!isOpen) return undefined;

    pushDialog({
      id: dialogId,
      getPortalElement: () => portalRef.current,
    });

    return () => {
      popDialog(dialogId);
    };
  }, [isOpen, dialogId]);

  useFocusTrap(panelRef, {
    isOpen,
    isActive: checkIsTopmost,
    initialFocusRef,
  });

  // Dismiss only the topmost open dialog on Escape.
  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return undefined;

    const handleKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      if (!isDialogTopmost(dialogId)) return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current?.();
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, dialogId]);

  if (!isOpen || typeof document === 'undefined') return null;

  const handleBackdropClick = (event) => {
    if (closeOnBackdropClick && event.target === event.currentTarget) {
      onCloseRef.current?.();
    }
  };

  const renderedChildren =
    typeof children === 'function' ? children({ titleId }) : children;

  return createPortal(
    <div
      ref={portalRef}
      onClick={handleBackdropClick}
      className={`${isCrimson ? 'theme-crimson ' : ''}${backdropClassName}`}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`outline-none ${panelClassName}`}
      >
        {typeof children !== 'function' && title && (
          <h2 id={titleId} className="sr-only">
            {title}
          </h2>
        )}
        {renderedChildren}
      </div>
    </div>,
    document.body
  );
}

export default AccessibleDialog;
