import { useEffect, useRef } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  'object',
  'embed',
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function isElementVisible(element) {
  if (!element || element.hasAttribute('hidden')) return false;
  if (element.closest('[hidden], [inert]')) return false;
  const style = window.getComputedStyle(element);
  if (style.display === 'none' || style.visibility === 'hidden') return false;
  return element.getClientRects().length > 0;
}

export function getFocusableElements(container) {
  if (!container) return [];
  const candidates = container.querySelectorAll(FOCUSABLE_SELECTOR);
  return Array.from(candidates).filter(isElementVisible);
}

/**
 * Traps keyboard focus within `containerRef` while `isOpen` is true and
 * `isActive` (topmost dialog) is true, moving initial focus into the container
 * on open and restoring focus to the triggering element on close.
 */
export function useFocusTrap(
  containerRef,
  { isOpen, isActive = true, initialFocusRef = null } = {}
) {
  const previousFocusRef = useRef(null);
  const isActiveRef = useRef(isActive);

  useEffect(() => {
    isActiveRef.current = isActive;
  }, [isActive]);

  // Capture trigger element and move initial focus on open; restore on close.
  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return undefined;

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    previousFocusRef.current = previouslyFocused;

    const container = containerRef.current;
    if (container) {
      const target =
        initialFocusRef?.current && isElementVisible(initialFocusRef.current)
          ? initialFocusRef.current
          : getFocusableElements(container)[0] || container;

      if (target && typeof target.focus === 'function') {
        target.focus({ preventScroll: true });
      }
    }

    return () => {
      const toRestore = previousFocusRef.current;
      previousFocusRef.current = null;
      if (toRestore && toRestore.isConnected && typeof toRestore.focus === 'function') {
        toRestore.focus({ preventScroll: true });
      }
    };
  }, [isOpen, containerRef, initialFocusRef]);

  // Trap Tab / Shift+Tab and guard against focus escaping the topmost dialog.
  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return undefined;

    const checkActive = () => {
      const current = isActiveRef.current;
      return typeof current === 'function' ? current() : Boolean(current);
    };

    const handleKeyDown = (event) => {
      if (event.key !== 'Tab' || !checkActive()) return;
      const container = containerRef.current;
      if (!container) return;

      const focusable = getFocusableElements(container);
      if (focusable.length === 0) {
        event.preventDefault();
        container.focus({ preventScroll: true });
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;

      if (event.shiftKey) {
        if (active === first || !container.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !container.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };

    const handleFocusIn = (event) => {
      if (!checkActive()) return;
      const container = containerRef.current;
      if (!container) return;
      if (event.target instanceof Node && !container.contains(event.target)) {
        const focusable = getFocusableElements(container);
        const fallback = focusable[0] || container;
        if (fallback && typeof fallback.focus === 'function') {
          fallback.focus({ preventScroll: true });
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    document.addEventListener('focusin', handleFocusIn);

    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      document.removeEventListener('focusin', handleFocusIn);
    };
  }, [isOpen, containerRef]);
}

export default useFocusTrap;
