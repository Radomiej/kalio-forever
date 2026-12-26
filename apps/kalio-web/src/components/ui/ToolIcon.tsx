import { createElement } from 'react';
import {
  AppWindow, Boxes, BrainCircuit, Database, FilePen, FileText, FolderTree, Globe, Hourglass, Image, Palette,
  ScanSearch, Search, ShieldAlert, Sparkles, SquareTerminal, UserRound, Users, Workflow, Wrench, type LucideIcon,
} from 'lucide-react';

/** First match wins, so the specific patterns come before the broad ones. */
const TOOL_ICONS: ReadonlyArray<readonly [RegExp, LucideIcon]> = [
  [/^(architecture_|run_sub_agentflow)/, Workflow],
  [/cli_agent|^terminal_/, SquareTerminal],
  [/subagent/, Users],
  [/raapp/, AppWindow],
  [/^web_/, Globe],
  [/^blender_/, Boxes],
  [/^image_/, Image],
  [/^design_/, Palette],
  [/^memory_/, BrainCircuit],
  [/^persona_/, UserRound],
  [/^skill_/, Sparkles],
  [/^kv_/, Database],
  [/^(ide_|refresh_project_context)/, ScanSearch],
  [/search/, Search],
  [/^v?fs_(write|edit|delete)/, FilePen],
  [/^v?fs_list/, FolderTree],
  [/^v?fs_/, FileText],
  [/^wait_/, Hourglass],
  [/^escalate/, ShieldAlert],
];

export function toolIconFor(toolName: string): LucideIcon {
  return TOOL_ICONS.find(([pattern]) => pattern.test(toolName))?.[1] ?? Wrench;
}

/** Decorative: the tool name is always written next to it. */
export function ToolIcon({ toolName, size = 12, className = 'shrink-0 text-muted' }: {
  toolName: string;
  size?: number;
  className?: string;
}) {
  return createElement(toolIconFor(toolName), { size, className, 'aria-hidden': true });
}
