import { useState } from 'react';
import { Check, Copy, Download, FileCode2, GitBranch, KeyRound, Rocket } from 'lucide-react';
import { get } from '../services/api';
import { Button, ErrorBanner, IconTile, SectionHeader } from './ui';

const STEPS = [
  {
    icon: FileCode2,
    title: 'Add the DevFlow workflow file',
    text: 'Copy .github/workflows/devflow-pipeline.yml (or save it as .github/workflows/devflow.yml) into your repository and push it to the default branch. It must keep the workflow_dispatch trigger. The workflow runs checkout, install, build, test, artifacts and Docker image creation.',
  },
  {
    icon: KeyRound,
    title: 'Add Docker Hub secrets',
    text: 'In GitHub → Settings → Secrets and variables → Actions, add DOCKERHUB_USERNAME and DOCKERHUB_TOKEN. Without them the image is built but not pushed.',
  },
  {
    icon: GitBranch,
    title: 'Let the GitHub token reach the workflow',
    text: 'DevFlow needs a GitHub token with the "repo" and "workflow" scopes to read repositories and dispatch workflow runs.',
  },
  {
    icon: Rocket,
    title: 'Run the pipeline',
    text: 'Come back to DevFlow, re-analyze the repository, pick a branch and press Run Pipeline. DevFlow never pushes code to your repository.',
  },
];

/** Shows how to add the DevFlow workflow to a user repository and lets the user copy or download it. */
export function WorkflowGuide({ missing = false, onReanalyzed }) {
  const [template, setTemplate] = useState(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const loadTemplate = async () => {
    if (template) return template;
    setBusy(true);
    setError(null);
    try {
      const res = await get('/repositories/workflow-template');
      setTemplate(res);
      return res;
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Could not load the workflow template.');
      return null;
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    const res = await loadTemplate();
    if (!res) return;
    try {
      await navigator.clipboard.writeText(res.content);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = res.content;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  const download = async () => {
    const res = await loadTemplate();
    if (!res) return;
    const blob = new Blob([res.content], { type: 'text/yaml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = res.fileName;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className={missing ? 'rounded-2xl border border-amber-200 bg-[#fffaf2] p-5' : ''}>
      <SectionHeader
        title={missing ? 'This repository has no DevFlow workflow yet' : 'Prepare your repository for CI/CD'}
        subtitle={missing ? 'Add .github/workflows/devflow.yml, devflow.yaml or devflow-pipeline.yml with workflow_dispatch to the default branch, then re-analyze.' : 'Four small steps, no code changes from DevFlow.'}
      />
      {error ? <ErrorBanner message={error} className="mb-3" /> : null}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {STEPS.map((step, i) => (
          <div key={step.title} className="flex gap-3 rounded-xl border border-line bg-white p-4">
            <IconTile icon={step.icon} tone={i === 0 ? 'brand' : 'lav'} size="sm" />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-ink">
                <span className="mr-1.5 font-mono text-[10px] font-medium text-brand-600">0{i + 1}</span>
                {step.title}
              </p>
              <p className="mt-1 text-[11px] leading-relaxed text-muted">{step.text}</p>
            </div>
          </div>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button variant="dark" size="sm" icon={copied ? Check : Copy} onClick={copy} disabled={busy}>
          {copied ? 'Workflow YAML copied' : 'Copy workflow YAML'}
        </Button>
        <Button variant="outline" size="sm" icon={Download} onClick={download} disabled={busy}>
          Download devflow-pipeline.yml
        </Button>
        {missing && onReanalyzed ? (
          <Button variant="soft" size="sm" onClick={onReanalyzed}>
            I added it — re-analyze
          </Button>
        ) : null}
      </div>
    </div>
  );
}
