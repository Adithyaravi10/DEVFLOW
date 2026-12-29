import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { get, post } from '../services/api';

const AuthContext = createContext({
  loading: true,
  admin: false,
  authConfigured: false,
  localOpen: false,
  hosted: false,
  refresh: () => {},
  login: async () => {},
  logout: async () => {},
});

export function AuthProvider({ children }) {
  const [state, setState] = useState({
    loading: true,
    admin: false,
    authConfigured: false,
    localOpen: false,
    hosted: false,
  });

  const refresh = useCallback(async () => {
    try {
      const data = await get('/auth/me');
      setState({
        loading: false,
        admin: Boolean(data?.admin),
        authConfigured: Boolean(data?.authConfigured),
        localOpen: Boolean(data?.localOpen),
        hosted: Boolean(data?.hosted),
      });
    } catch {
      setState((prev) => ({ ...prev, loading: false, admin: false }));
    }
  }, []);

  useEffect(() => {
    refresh();
    const onUnauthorized = () => setState((prev) => (prev.localOpen ? prev : { ...prev, admin: false }));
    const onFocus = () => {
      if (!state.localOpen && !state.loading) refresh();
    };
    window.addEventListener('devflow:unauthorized', onUnauthorized);
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('devflow:unauthorized', onUnauthorized);
      window.removeEventListener('focus', onFocus);
    };
  }, [refresh, state.localOpen, state.loading]);

  const login = useCallback(async (password) => {
    const data = await post('/auth/login', { password });
    setState({
      loading: false,
      admin: true,
      authConfigured: true,
      localOpen: false,
      hosted: Boolean(data?.hosted),
    });
    return data;
  }, []);

  const logout = useCallback(async () => {
    try {
      await post('/auth/logout');
    } catch {
      // Clear the local state even if the request fails.
    }
    setState((prev) => ({ ...prev, admin: false }));
  }, []);

  const value = useMemo(() => ({ ...state, refresh, login, logout }), [state, refresh, login, logout]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}
