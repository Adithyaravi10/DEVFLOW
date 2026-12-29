import { Routes, Route, Link } from 'react-router-dom';
import { AppLayout } from './layouts/AppLayout';
import Dashboard from './pages/Dashboard';
import Repositories from './pages/Repositories';
import ConnectRepository from './pages/ConnectRepository';
import RepositoryDetail from './pages/RepositoryDetail';
import Pipelines from './pages/Pipelines';
import PipelineDetail from './pages/PipelineDetail';
import Images from './pages/Images';
import Containers from './pages/Containers';
import Deployments from './pages/Deployments';
import Monitoring from './pages/Monitoring';
import Logs from './pages/Logs';
import Settings from './pages/Settings';
import Assistant from './pages/Assistant';
import Integrations from './pages/Integrations';
import Login from './pages/Login';
import { AdminRoute } from './components/AdminRoute';
import { Button, EmptyState } from './components/ui';
import { Compass } from 'lucide-react';

function NotFound() {
  return (
    <div className="card p-8">
      <p className="overline-label mb-3 text-brand-600">Error 404</p>
      <EmptyState
        icon={Compass}
        title="This page does not exist"
        text="The page you opened is not part of DevFlow. Go back to the dashboard to continue."
        action={
          <Link to="/">
            <Button variant="dark">Back to dashboard</Button>
          </Link>
        }
      />
    </div>
  );
}

export default function App() {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route path="/" element={<Dashboard />} />
        <Route path="/repositories" element={<Repositories />} />
        <Route path="/repositories/:id" element={<RepositoryDetail />} />
        <Route path="/pipelines" element={<Pipelines />} />
        <Route path="/pipelines/:id" element={<PipelineDetail />} />
        <Route path="/monitoring" element={<Monitoring />} />
        <Route path="/login" element={<Login />} />
        <Route path="/repositories/connect" element={<AdminRoute><ConnectRepository /></AdminRoute>} />
        <Route path="/images" element={<AdminRoute><Images /></AdminRoute>} />
        <Route path="/containers" element={<AdminRoute><Containers /></AdminRoute>} />
        <Route path="/deployments" element={<AdminRoute><Deployments /></AdminRoute>} />
        <Route path="/logs" element={<AdminRoute><Logs /></AdminRoute>} />
        <Route path="/settings" element={<AdminRoute><Settings /></AdminRoute>} />
        <Route path="/assistant" element={<AdminRoute><Assistant /></AdminRoute>} />
        <Route path="/integrations" element={<AdminRoute><Integrations /></AdminRoute>} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
