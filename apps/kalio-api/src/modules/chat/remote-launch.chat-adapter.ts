import { Injectable } from '@nestjs/common';
import type { ChatSession, CreateSessionDto, RemoteLaunchChatPort, RemoteLaunchOption, SessionRuntimeContext } from '@kalio/types';
import { SessionsService } from './sessions.service';
import { ProjectsService } from './projects.service';

/** Chat-owned side of the remote launch flow: projects and session creation, as plain data. */
@Injectable()
export class RemoteLaunchChatAdapter implements RemoteLaunchChatPort {
  constructor(private readonly sessions: SessionsService, private readonly projects: ProjectsService) {}

  async listProjects(): Promise<RemoteLaunchOption[]> {
    return (await this.projects.list()).map((project) => ({ id: project.id, label: project.name }));
  }
  listSessions(limit: number): Promise<ChatSession[]> {
    return this.sessions.list({ limit });
  }
  async createSession(dto: CreateSessionDto): Promise<{ id: string }> {
    const session = await this.sessions.create(dto);
    return { id: session.id };
  }
  updateSession(id: string, patch: { personaId?: string; executionProfileId?: string; runtimeContext?: SessionRuntimeContext }): Promise<void> {
    return this.sessions.update(id, patch);
  }
  async assertProjectAssignable(projectId: string): Promise<{ path?: string | null }> {
    const project = await this.projects.assertAssignable(projectId);
    return { path: project.path };
  }
}
