import { useEffect, useRef, useState } from 'react';
import { socket, socketEnabled } from '../services/socket';

const FALLBACK_REFRESH_MS = 15000;

/** Subscribe to a Socket.io event. The handler ref is kept fresh to avoid re-subscribing. */
export function useSocketEvent(event, handler) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!socket) return undefined;
    const listener = (payload) => ref.current(payload);
    socket.on(event, listener);
    return () => socket.off(event, listener);
  }, [event]);
}

/**
 * Reload data when a socket event arrives. Without WebSockets (hosted mode) the
 * page refreshes on a timer and when the tab becomes visible again.
 */
export function useLiveReload(events, reload, delay = 1200) {
  const timer = useRef(null);
  useEffect(() => {
    if (!socket) {
      const interval = setInterval(() => reload(), FALLBACK_REFRESH_MS);
      const onVisible = () => {
        if (document.visibilityState === 'visible') reload();
      };
      document.addEventListener('visibilitychange', onVisible);
      return () => {
        clearInterval(interval);
        document.removeEventListener('visibilitychange', onVisible);
      };
    }
    const handler = () => {
      if (timer.current) return;
      timer.current = setTimeout(() => {
        timer.current = null;
        reload();
      }, delay);
    };
    events.forEach((evt) => socket.on(evt, handler));
    return () => {
      events.forEach((evt) => socket.off(evt, handler));
      if (timer.current) clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [events.join('|'), reload, delay]);
}

export function useSocketStatus() {
  const [connected, setConnected] = useState(socket ? socket.connected : false);
  useEffect(() => {
    if (!socket) return undefined;
    const onConnect = () => setConnected(true);
    const onDisconnect = () => setConnected(false);
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
    };
  }, []);
  return { connected, enabled: socketEnabled };
}
