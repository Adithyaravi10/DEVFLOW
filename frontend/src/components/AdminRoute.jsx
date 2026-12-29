import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { Card, LoadingBlock } from './ui';

export function AdminRoute({ children }) {
  const { loading, admin } = useAuth();
  const location = useLocation();
  if (loading) return <Card><LoadingBlock label="Checking admin session…" /></Card>;
  if (!admin) return <Navigate to="/login" replace state={{ from: location }} />;
  return children;
}
