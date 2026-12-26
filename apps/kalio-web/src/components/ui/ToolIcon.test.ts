import { AppWindow, FilePen, FileText, FolderTree, Globe, Search, SquareTerminal, Users, Workflow, Wrench } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { toolIconFor } from './ToolIcon';

describe('toolIconFor', () => {
  it.each([
    ['vfs_write', FilePen], ['fs_edit', FilePen], ['vfs_read', FileText], ['fs_list', FolderTree],
    ['vfs_grep_search', Search], ['search_project_context', Search], ['web_search', Globe],
    ['raapp_create', AppWindow], ['run_raapp', AppWindow], ['terminal_spawn', SquareTerminal],
    ['run_cli_agent', SquareTerminal], ['run_subagent', Users], ['run_sub_agentflow', Workflow],
  ])('picks the family icon for %s', (toolName, icon) => {
    expect(toolIconFor(toolName)).toBe(icon);
  });

  it('falls back to the wrench for MCP and unknown tools', () => {
    expect(toolIconFor('acme_do_something')).toBe(Wrench);
  });
});
