import { useEffect, useRef, useState } from 'react';
import { socket } from '../services/socket';

/** Subscribe to a Socket.io event. The handler ref is kept fresh to avoid re-subscribing. */
export function useSocketEvent(event, handler) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const listener = (payload) => ref.current(payload);
    socket.on(event, listener);
    return () => socket.off(event, listener);
  }, [event]);
}

/** Reload data when any of the given socket events arrives (throttled). */
export function useLiveReload(events, reload, delay = 1200) {
  const timer = useRef(null);
  useEffect(() => {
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
  const [connected, setConnected] = useState(socket.connected);
  useEffect(() => {
    const onConnect = () => setConnected(true);
    const onDisconnect = () => setConnected(false);
    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
    };
  }, []);
  return connected;
}
