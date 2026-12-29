import { useEffect, useState } from 'react';
import { Plus, Trash2, Sparkles } from 'lucide-react';
import { EmptyState } from '../../components/ui/EmptyState';
import type { Skill } from '@kalio/types';

interface Props {
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}

export function SkillListPanel({ selectedId, onSelect }: Props) {
  const [skills, setSkills] = useState<Skill[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fail = (action: string, message: string, err: unknown) => {
    console.error(`[SkillListPanel] ${action} failed`, err);
    setError(`${message} Check that Kalio is running and try again.`);
  };

  useEffect(() => {
    fetch('/api/skills')
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json() as Promise<Skill[]>; })
      .then((data) => setSkills(data))
      .catch((err: unknown) => {
        console.error('[SkillListPanel] load failed', err);
        setError('Could not load the skills. Check that Kalio is running and try again.');
      })
      .finally(() => setLoading(false));
  }, []);

  const handleCreate = async () => {
    setError(null);
    try {
      const res = await fetch('/api/skills', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'New Skill', description: '', prompt: '' }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const skill = await res.json() as Skill;
      setSkills((prev) => [...prev, skill]);
      onSelect(skill.id);
    } catch (err) { fail('create', 'Could not create a skill.', err); }
  };

  const handleDelete = async (id: string, name: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!window.confirm(`Delete the skill "${name}"? This cannot be undone.`)) return;
    setError(null);
    try {
      const response = await fetch(`/api/skills/${id}`, { method: 'DELETE' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setSkills((prev) => prev.filter((s) => s.id !== id));
      if (selectedId === id) onSelect(null);
    } catch (err) { fail('delete', `Could not delete "${name}".`, err); }
  };

  return (
    <div className="flex flex-col h-full">
      <div className="px-3 py-2 border-b border-base-300 flex items-center gap-2">
        <Sparkles size={14} className="text-muted" />
        <span className="text-sm font-semibold flex-1">Skills</span>
        <button className="btn btn-xs btn-ghost" onClick={handleCreate} title="New skill" data-testid="new-skill-btn">
          <Plus size={14} />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto">
        {loading && <p className="text-xs text-muted p-3">Loading…</p>}
        {error && <p role="alert" className="p-3 text-xs text-error">{error}</p>}
        {!loading && !error && skills.length === 0 && (
          <EmptyState icon={Sparkles} title="No skills yet" hint="Click + to create one." />
        )}
        {skills.map((skill) => (
          <button
            key={skill.id}
            data-testid="skill-item"
            onClick={() => onSelect(skill.id)}
            className={`w-full text-left px-3 py-2 text-sm flex items-center gap-2 hover:bg-base-200 transition-colors group ${selectedId === skill.id ? 'bg-base-300' : ''}`}
          >
            <span className="flex-1 truncate">{skill.name}</span>
            <span className="badge badge-xs opacity-60 shrink-0">{skill.source}</span>
            <span
              onClick={(e) => handleDelete(skill.id, skill.name, e)}
              role="button"
              aria-label={`Delete skill ${skill.name}`}
              data-testid="skill-delete-btn"
              className="opacity-0 group-hover:opacity-100 transition-opacity text-error hover:text-error cursor-pointer"
            >
              <Trash2 size={12} />
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
