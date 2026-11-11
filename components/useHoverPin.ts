'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Popup provider: hover = mở tạm thời, click = ghim (giữ mở khi rời chuột).
 * Click lần nữa / nút đóng / click ra ngoài = đóng. Trạng thái ghim nhớ theo storageKey.
 */
export function useHoverPin(storageKey: string) {
  const [pinned, setPinned] = useState(false);
  const [hovering, setHovering] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const firstPersist = useRef(true);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelClose = useCallback(() => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }, []);

  useEffect(() => {
    if (window.localStorage.getItem(storageKey) === '1') setPinned(true);
  }, [storageKey]);

  useEffect(() => {
    if (firstPersist.current) {
      firstPersist.current = false;
      return;
    }
    window.localStorage.setItem(storageKey, pinned ? '1' : '0');
  }, [storageKey, pinned]);

  const close = useCallback(() => {
    cancelClose();
    setPinned(false);
    setHovering(false);
  }, [cancelClose]);

  useEffect(() => () => cancelClose(), [cancelClose]);

  const toggle = useCallback(() => {
    if (pinned) close();
    else setPinned(true);
  }, [pinned, close]);

  useEffect(() => {
    if (!pinned) return;
    const onDown = (e: MouseEvent): void => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) close();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [pinned, close]);

  return {
    wrapRef,
    show: pinned || hovering,
    pinned,
    close,
    toggle,
    bind: {
      // trễ đóng một chút để chuột kịp băng qua khoảng trống sang popup
      onMouseEnter: () => {
        cancelClose();
        setHovering(true);
      },
      onMouseLeave: () => {
        cancelClose();
        closeTimer.current = setTimeout(() => setHovering(false), 250);
      },
    },
  };
}
