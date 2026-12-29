import { useEffect, useState } from 'react';
import { ArrowLeft, Save, Sparkles } from 'lucide-react';
import type { Skill, UpdateSkillDto } from '@kalio/types';

interface Props {
  skillId: string | null;
  /** Small screens show the editor instead of the list. */
  onBack?: () => void;
}

export function SkillEditorPanel({ skillId, onBack }: Props) {
  const [skill, setSkill] = useState<Skill | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [prompt, setPrompt] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setSkill(null);
    setSaved(false);
    setError(null);
    if (!skillId) return;
    fetch(`/api/skills/${skillId}`)
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json() as Promise<Skill>; })
      .then((data) => {
        if (!active) return;
        setSkill(data);
        setName(data.name);
        setDescription(data.description);
        setPrompt(data.prompt);
      })
      .catch((err: unknown) => {
        console.error('[SkillEditorPanel] load failed', err);
        if (active) setError('Could not open this skill. Check that Kalio is running and select it again.');
      });
    return () => { active = false; };
  }, [skillId]);

  const handleSave = async () => {
    if (!skill) return;
    setSaving(true);
    setError(null);
    const dto: UpdateSkillDto = { name, description, prompt };
    try {
      const response = await fetch(`/api/skills/${skill.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(dto),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } catch (err) {
      console.error('[SkillEditorPanel] save failed', err);
      setError('Not saved. Your text is still here; check that Kalio is running and save again.');
    } finally {
      setSaving(false);
    }
  };

  if (!skillId) {
    return (
      <div className="flex items-center justify-center h-full text-muted text-sm">
        <div className="text-center">
          <Sparkles size={32} className="mx-auto mb-2 opacity-30" />
          <p>Select a skill to edit</p>
        </div>
      </div>
    );
  }

  const backButton = onBack && (
    <button type="button" className="btn btn-ghost btn-sm min-h-10 w-fit gap-2 md:hidden" onClick={onBack}>
      <ArrowLeft size={14} aria-hidden="true" /> Back to skills
    </button>
  );

  if (!skill) return (
    <div className="p-4 text-sm">
      {backButton}
      {error ? <p role="alert" className="text-error">{error}</p> : <p className="text-muted">Loading…</p>}
    </div>
  );

  return (
    <div data-testid="skill-editor" className="flex flex-col h-full p-4 gap-4 max-w-2xl overflow-y-auto">
      {backButton}
      <div className="flex items-center gap-2">
        <Sparkles size={16} className="text-primary" />
        <h2 className="text-base font-semibold flex-1">Skill Editor</h2>
        <button
          className={`btn btn-sm btn-primary ${saving ? 'loading' : ''}`}
          data-testid="skill-save-btn"
          onClick={handleSave}
          disabled={saving}
        >
          {saved ? '✓ Saved' : <><Save size={13} className="mr-1" />Save</>}
        </button>
      </div>
      {error && <p role="alert" className="text-sm text-error">{error}</p>}

      <div className="form-control gap-1">
        <label className="label py-0"><span className="label-text text-xs">Name</span></label>
        <input
          data-testid="skill-name-input"
          className="input input-sm input-bordered w-full"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>

      <div className="form-control gap-1">
        <label className="label py-0"><span className="label-text text-xs">Description</span></label>
        <input
          className="input input-sm input-bordered w-full"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="What does this skill do?"
        />
      </div>

      <div className="flex flex-1 flex-col gap-1">
        <label className="label flex-wrap justify-between py-0">
          <span className="label-text text-xs">System Prompt Injection</span>
          <span className="label-text-alt text-xs text-muted">Injected into system prompt when skill is active</span>
        </label>
        <textarea
          className="textarea textarea-bordered w-full flex-1 font-mono text-xs resize-none min-h-40"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Enter the prompt snippet this skill injects…"
        />
      </div>

      <div className="text-xs text-muted">
        Source: <span className="badge badge-xs">{skill.source}</span>
        {' · '}Created: {new Date(skill.createdAt).toLocaleDateString()}
      </div>
    </div>
  );
}
