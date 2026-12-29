'use client';

import { useEffect, useRef, useState } from 'react';

/** A card number is at least this long; shorter digit runs are stray keys. */
const MIN_DIGITS = 4;
/** No key for this long ends a number the reader sent without Enter. */
const IDLE_MS = 200;
/** A reader types far faster than a person; slower keys wait for Enter. */
const MAX_READER_GAP_MS = 60;

/**
 * Listens for a USB card reader while `active`. The reader acts as a keyboard: it
 * types the card's digits, usually followed by Enter, or pastes them. The keys are
 * taken from the whole page, so no field has to hold the focus. Digits typed by hand
 * work too, sent with Enter. Returns the digits received so far.
 */
export function useCardReader(active: boolean, onCard: (cardNumber: string) => void): string {
  const [typed, setTyped] = useState('');
  const handler = useRef(onCard);
  handler.current = onCard;

  useEffect(() => {
    if (!active) return;
    let digits = '';
    let startedAt = 0;
    let lastAt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const show = (next: string): void => {
      digits = next;
      setTyped(next);
    };
    const send = (): void => {
      clearTimeout(timer);
      const card = digits;
      show('');
      if (card.length >= MIN_DIGITS) handler.current(card);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (/^\d$/.test(event.key)) {
        event.preventDefault();
        const now = Date.now();
        if (!digits) startedAt = now;
        lastAt = now;
        show(digits + event.key);
        clearTimeout(timer);
        timer = setTimeout(() => {
          const gap = (lastAt - startedAt) / Math.max(digits.length - 1, 1);
          if (digits.length >= MIN_DIGITS && gap <= MAX_READER_GAP_MS) send();
        }, IDLE_MS);
      } else if (event.key === 'Enter' && digits) {
        // The reader's Enter must not press whichever button has the focus.
        event.preventDefault();
        event.stopPropagation();
        send();
      } else if (event.key === 'Backspace' && digits) {
        event.preventDefault();
        show(digits.slice(0, -1));
      }
    };
    const onPaste = (event: ClipboardEvent): void => {
      const pasted = event.clipboardData?.getData('text').trim() ?? '';
      if (!/^\d+$/.test(pasted)) return;
      event.preventDefault();
      show(pasted);
      send();
    };

    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('paste', onPaste, true);
    return () => {
      clearTimeout(timer);
      setTyped('');
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('paste', onPaste, true);
    };
  }, [active]);

  return typed;
}
