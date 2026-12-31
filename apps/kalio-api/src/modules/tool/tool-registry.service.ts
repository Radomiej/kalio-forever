import { Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { ToolMeta, ToolCallRequest } from '@kalio/types';
import { TOOL_METADATA, type ToolOptions } from '../../common/decorators/tool.decorator';
import { VFSWriteTool } from './tools/vfs-write.tool';
import { VFSReadTool } from './tools/vfs-read.tool';
import { VFSListTool } from './tools/vfs-list.tool';
import { VFSGrepSearchTool, VFSFileSearchTool } from './tools/vfs-search.tools';
import { MessageSubagentTool, SpawnSubagentTool, SubagentTool } from './tools/subagent.tool';
import { FsReadTool } from './tools/fs-read.tool';
import { FsListTool } from './tools/fs-list.tool';
import { FsWriteTool } from './tools/fs-write.tool';
import { FsEditTool } from './tools/fs-edit.tool';
import { KVWriteTool, KVReadTool, KVListTool, KVDeleteTool } from './tools/kv.tools';
import { GrepSearchTool, FileSearchTool } from './tools/file-search.tools';
import { TerminalSpawnTool, TerminalListTool, TerminalOutputTool, TerminalKillTool } from './tools/terminal.tools';
import { RaAppCreateTool, RaAppCompileTool, RunRaAppTool, ListRaAppsTool } from './tools/raapp.tools';
import { DesignPreviewTool } from './tools/design-preview.tool';
import { RaAppGetTool, RaAppEditTool, RaAppDeleteTool } from './tools/raapp-crud.tools';
import { RaAppCreateDraftTool, RaAppExecuteDslTool, RaAppPublishDraftTool } from './tools/raapp-draft.tools';
import { RaAppTestTool } from './tools/raapp-test.tools';
import { MemoryIngestTool, MemorySearchTool, MemoryIngestConversationTool } from './tools/memory.tools';
import { WebSearchTool } from './tools/web-search.tool';
import { ListToolsTool } from './tools/list-tools.tool';
import { GetToolDetailsTool } from './tools/get-tool-details.tool';
import { GetCliAgentStatusTool, MessageCliAgentTool, SpawnCliAgentTool, StopCliAgentTool } from './tools/cli-agent-session.tools';
import { WaitForTool } from './tools/wait-for.tool';
import { RunCliAgentTool } from './tools/run-cli-agent.tool';
import { RunSubAgentFlowTool } from './tools/run-sub-agentflow.tool';
import { ImageGenerateTool } from './tools/image-generate.tool';
import { BlenderRenderTool } from './tools/blender-render.tool';
import { VideoWatchTool } from './tools/video-watch.tool';
import { ImageEditTool } from './tools/image-edit.tool';
import { ImageViewTool } from './tools/image-view.tool';
import { SkillListTool, SkillReadTool, SkillCreateTool, SkillUpdateTool, SkillDeleteTool } from './tools/skill.tools';
import { PersonaListTool, PersonaCreateTool, PersonaUpdateTool, PersonaDeleteTool } from './tools/persona.tools';
import { EscalateTool } from './tools/escalate.tool';
import { IdeDiagnosticsTool, IdeQueryTool, IdeStatusTool } from '../code-intelligence/code-intelligence.tools';
import { RefreshProjectContextTool, SearchProjectContextTool } from './tools/project-context.tools';

/** Minimal registry entry shape — structurally compatible with chat module's ToolRegistryEntry. */
export interface ToolEntry {
  meta: ToolMeta;
  readonly catalogEntryId?: string;
  readonly executorImplementationId?: string;
  readonly executorImplementationVersion?: number;
  execute(req: ToolCallRequest): Promise<unknown>;
}

type RegisteredToolEntry = ToolEntry & { defaultRequiresConfirmation: boolean };

type HasExecute = { execute(req: ToolCallRequest): Promise<unknown> };

// Explicit first executor contracts. Bump the affected implementation version
// when executor semantics/dependencies change its durable proof contract.
// Names/functions/constructors never generate identities; unlisted tools omit them.
const HOST_DISPATCH_IDENTITIES: ReadonlyMap<string, readonly [string, string, number]> = new Map([
  ['fs_list', ['kalio.catalog.fs-list', 'kalio.executor.fs-list', 1]],
  ['fs_read', ['kalio.catalog.fs-read', 'kalio.executor.fs-read', 1]],
  ['fs_write', ['kalio.catalog.fs-write', 'kalio.executor.fs-write', 1]],
  ['fs_edit', ['kalio.catalog.fs-edit', 'kalio.executor.fs-edit', 1]],
  ['terminal_spawn', ['kalio.catalog.terminal-spawn', 'kalio.executor.terminal-spawn', 1]],
  ['terminal_list', ['kalio.catalog.terminal-list', 'kalio.executor.terminal-list', 1]],
  ['terminal_output', ['kalio.catalog.terminal-output', 'kalio.executor.terminal-output', 1]],
  ['run_sub_agentflow', ['kalio.catalog.run-sub-agentflow', 'kalio.executor.run-sub-agentflow', 1]],
]);

/**
 * Reads @Tool() metadata off every tool class and exposes a typed registry
 * that ChatModule can consume via DI without direct cross-module imports.
 */
@Injectable()
export class ToolRegistryService {
  private readonly entries: RegisteredToolEntry[];

  constructor(
    private readonly reflector: Reflector,
    private readonly vfsWrite: VFSWriteTool,
    private readonly vfsRead: VFSReadTool,
    private readonly vfsList: VFSListTool,
    private readonly vfsGrepSearch: VFSGrepSearchTool,
    private readonly vfsFileSearch: VFSFileSearchTool,
    private readonly subagent: SubagentTool,
    private readonly spawnSubagent: SpawnSubagentTool,
    private readonly messageSubagent: MessageSubagentTool,
    private readonly fsRead: FsReadTool,
    private readonly fsList: FsListTool,
    private readonly fsWrite: FsWriteTool,
    private readonly fsEdit: FsEditTool,
    private readonly kvWrite: KVWriteTool,
    private readonly kvRead: KVReadTool,
    private readonly kvList: KVListTool,
    private readonly kvDelete: KVDeleteTool,
    private readonly grepSearch: GrepSearchTool,
    private readonly fileSearch: FileSearchTool,
    private readonly terminalSpawn: TerminalSpawnTool,
    private readonly terminalList: TerminalListTool,
    private readonly terminalOutput: TerminalOutputTool,
    private readonly terminalKill: TerminalKillTool,
    private readonly raappCreate: RaAppCreateTool,
    private readonly raappCompile: RaAppCompileTool,
    private readonly runRaApp: RunRaAppTool,
    private readonly listRaApps: ListRaAppsTool,
    private readonly designPreview: DesignPreviewTool,
    private readonly raappGet: RaAppGetTool,
    private readonly raappEdit: RaAppEditTool,
    private readonly raappDelete: RaAppDeleteTool,
    private readonly raappCreateDraft: RaAppCreateDraftTool,
    private readonly raappExecuteDsl: RaAppExecuteDslTool,
    private readonly raappPublishDraft: RaAppPublishDraftTool,
    private readonly raappTest: RaAppTestTool,
    private readonly memoryIngest: MemoryIngestTool,
    private readonly memorySearch: MemorySearchTool,
    private readonly memoryIngestConversation: MemoryIngestConversationTool,
    private readonly refreshProjectContext: RefreshProjectContextTool,
    private readonly searchProjectContext: SearchProjectContextTool,
    private readonly webSearch: WebSearchTool,
    private readonly listTools: ListToolsTool,
    private readonly getToolDetails: GetToolDetailsTool,
    private readonly spawnCliAgent: SpawnCliAgentTool,
    private readonly messageCliAgent: MessageCliAgentTool,
    private readonly getCliAgentStatus: GetCliAgentStatusTool,
    private readonly stopCliAgent: StopCliAgentTool,
    private readonly waitFor: WaitForTool,
    private readonly runCliAgent: RunCliAgentTool,
    private readonly runSubAgentFlow: RunSubAgentFlowTool,
    private readonly imageGenerate: ImageGenerateTool,
    private readonly imageEdit: ImageEditTool,
    private readonly imageView: ImageViewTool,
    private readonly skillList: SkillListTool,
    private readonly skillRead: SkillReadTool,
    private readonly skillCreate: SkillCreateTool,
    private readonly skillUpdate: SkillUpdateTool,
    private readonly skillDelete: SkillDeleteTool,
    private readonly personaList: PersonaListTool,
    private readonly personaCreate: PersonaCreateTool,
    private readonly personaUpdate: PersonaUpdateTool,
    private readonly personaDelete: PersonaDeleteTool,
    private readonly escalate: EscalateTool,
    private readonly ideQuery: IdeQueryTool,
    private readonly ideDiagnostics: IdeDiagnosticsTool,
    private readonly ideStatus: IdeStatusTool,
    private readonly blenderRender: BlenderRenderTool,
    private readonly videoWatch: VideoWatchTool,
  ) {
    const all: object[] = [
      vfsWrite, vfsRead, vfsList, vfsGrepSearch, vfsFileSearch, subagent, spawnSubagent, messageSubagent,
      fsRead, fsList, fsWrite, fsEdit,
      kvWrite, kvRead, kvList, kvDelete,
      grepSearch, fileSearch,
      terminalSpawn, terminalList, terminalOutput, terminalKill,
      raappCreate, raappCompile, runRaApp, listRaApps,
      designPreview,
      raappGet, raappEdit, raappDelete,
      raappCreateDraft, raappExecuteDsl, raappPublishDraft,
      raappTest,
      memoryIngest, memorySearch, memoryIngestConversation,
      refreshProjectContext, searchProjectContext,
      webSearch,
      listTools, getToolDetails,
      spawnCliAgent, messageCliAgent, getCliAgentStatus, stopCliAgent,
      waitFor,
      runCliAgent, runSubAgentFlow,
      imageGenerate, imageEdit, imageView,
      skillList, skillRead, skillCreate, skillUpdate, skillDelete,
      personaList, personaCreate, personaUpdate, personaDelete,
      escalate,
      ideQuery, ideDiagnostics, ideStatus,
      blenderRender,
      videoWatch,
    ];
    this.entries = all.map(t => this.toEntry(t));
  }

  getEntries(): ToolEntry[] {
    return this.entries;
  }

  getAllTools(): ToolMeta[] {
    return this.entries.map((entry) => entry.meta);
  }

  getToolsForSkills(skills: string[]): ToolMeta[] {
    const allowed = new Set(skills);
    return this.entries
      .map((entry) => entry.meta)
      .filter((meta) => allowed.has(meta.name));
  }

  /**
   * Update requiresConfirmation for a single tool in-memory.
   * Because ToolDispatchService holds references to the same meta objects,
   * this change is reflected immediately without a restart.
   */
  setOverride(toolName: string, requiresConfirmation: boolean): boolean {
    const entry = this.entries.find((e) => e.meta.name === toolName);
    if (!entry) return false;
    entry.meta.requiresConfirmation = entry.defaultRequiresConfirmation || requiresConfirmation;
    return true;
  }

  private toEntry(tool: object): RegisteredToolEntry {
    const opts = this.reflector.get<ToolOptions>(TOOL_METADATA, tool.constructor as NewableFunction);
    const defaultRequiresConfirmation = opts.requiresConfirmation ?? false;
    const entry: RegisteredToolEntry = {
      defaultRequiresConfirmation,
      meta: {
        name: opts.name,
        description: opts.description,
        parameters: opts.parameters,
        ...(opts.domain ? { domain: opts.domain } : {}),
        requiresConfirmation: defaultRequiresConfirmation,
      },
      execute: (req: ToolCallRequest) => (tool as HasExecute).execute(req),
    };
    const identity = HOST_DISPATCH_IDENTITIES.get(opts.name);
    if (identity) Object.defineProperties(entry, {
      catalogEntryId: { value: identity[0], enumerable: true },
      executorImplementationId: { value: identity[1], enumerable: true },
      executorImplementationVersion: { value: identity[2], enumerable: true },
    });
    return entry;
  }
}
