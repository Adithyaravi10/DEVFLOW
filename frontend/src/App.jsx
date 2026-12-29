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
        <Route path="/repositories/connect" element={<ConnectRepository />} />
        <Route path="/repositories/:id" element={<RepositoryDetail />} />
        <Route path="/pipelines" element={<Pipelines />} />
        <Route path="/pipelines/:id" element={<PipelineDetail />} />
        <Route path="/images" element={<Images />} />
        <Route path="/containers" element={<Containers />} />
        <Route path="/deployments" element={<Deployments />} />
        <Route path="/monitoring" element={<Monitoring />} />
        <Route path="/logs" element={<Logs />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
