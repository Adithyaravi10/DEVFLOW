import { useCallback, useEffect, useRef, useState } from 'react';
import { get, getErrorMessage } from '../services/api';

/**
 * Fetch data from the backend with loading / error state and a reload function.
 * Pass `silent: true` for background refreshes that must not show a spinner.
 */
export function useApi(path, { deps = [], enabled = true, silent = false, initial = null } = {}) {
  const [data, setData] = useState(initial);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState(null);
  const [tick, setTick] = useState(0);
  const silentRef = useRef(silent);
  silentRef.current = silent;

  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    if (!silentRef.current) setLoading(true);
    setError(null);
    get(path)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err) => {
        if (!cancelled) setError(getErrorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, enabled, tick, ...deps]);

  return { data, loading, error, reload, setData };
}
