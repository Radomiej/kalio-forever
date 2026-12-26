import { ChevronDown, Folder, Plus } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import type { Project } from '@kalio/types';
import type { ProjectSessionGroup } from './projectSessionListModel';

export interface ProjectSessionGroupsProps {
  groups: ProjectSessionGroup[];
  onNewChat?: (project: Project) => void;
  children: (entries: ProjectSessionGroup['entries'], project: Project) => ReactNode;
}

export function ProjectSessionGroups({ groups, onNewChat, children }: ProjectSessionGroupsProps) {
  const [expandedIds, setExpandedIds] = useState<Set<string> | null>(null);
  const activeGroupId = groups.find((group) => group.isExpanded)?.project.id;

  useEffect(() => {
    if (activeGroupId && !expandedIds?.has(activeGroupId)) {
      setExpandedIds(new Set([...(expandedIds ?? []), activeGroupId]));
    } else if (expandedIds === null && !activeGroupId) {
      const populated = groups.filter((group) => group.entries.length > 0).map((group) => group.project.id);
      if (populated.length > 0) setExpandedIds(new Set(populated));
    }
  }, [activeGroupId, expandedIds, groups]);

  return (
    <div className="space-y-1 p-1" data-testid="project-session-groups">
      {groups.map((group) => {
        const expanded = expandedIds?.has(group.project.id) || group.isExpanded;
        return (
          <section key={group.project.id} className="group/project relative overflow-hidden rounded-lg border border-base-300/70">
            <button
              type="button"
              className="flex w-full items-center gap-2 px-2.5 py-2 text-left hover:bg-base-200/70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
              aria-expanded={expanded}
              onClick={() => setExpandedIds((current) => {
                const next = new Set(current);
                if (next.has(group.project.id)) next.delete(group.project.id); else next.add(group.project.id);
                return next;
              })}
              data-testid={`project-group-${group.project.id}`}
            >
              <ChevronDown size={13} className={`shrink-0 transition-transform ${expanded ? '' : '-rotate-90'}`} />
              <Folder size={14} className="shrink-0 text-muted" />
              <span className="min-w-0 flex-1 truncate text-xs font-semibold">{group.project.name}</span>
              <span className="text-2xs text-muted">{group.entries.length}</span>
              {onNewChat && <span aria-hidden="true" className="w-6 shrink-0" />}
            </button>
            {onNewChat && (
              <button
                type="button"
                className="btn btn-ghost btn-xs absolute right-1.5 top-1.5 pointer-coarse:right-0 pointer-coarse:top-0 h-6 min-h-0 w-6 p-0 opacity-0 transition-opacity group-hover/project:opacity-100 focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary max-lg:opacity-100"
                aria-label={`New chat in ${group.project.name}`}
                title={`New chat in ${group.project.name}`}
                onClick={() => onNewChat(group.project)}
                data-testid={`project-new-chat-${group.project.id}`}
              >
                <Plus size={13} aria-hidden="true" />
              </button>
            )}
            {expanded && children(group.entries, group.project)}
          </section>
        );
      })}
    </div>
  );
}
