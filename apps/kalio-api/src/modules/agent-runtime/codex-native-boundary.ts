import { nanoid } from 'nanoid';

/** Named profiles are supported by Codex 0.167; its legacy sandbox shape cannot restrict reads. */
export function createCodexNativeBoundary(cwd?: string) {
  // A fresh id avoids merging a same-named profile's extra roots from user/project config.
  const permissions = `kalio_native_${nanoid().replace(/-/g, '_')}`;
  return {
    permissions,
    config: {
      'memories.use_memories': false,
      'memories.generate_memories': false,
      [`permissions.${permissions}`]: {
        filesystem: { ':root': 'deny', ':minimal': 'read', ...(cwd ? { [cwd]: 'read' } : {}) },
        network: { enabled: false },
      },
    },
    approvalPolicy: 'untrusted' as const,
    approvalsReviewer: 'user' as const,
  };
}

export type CodexNativeBoundary = ReturnType<typeof createCodexNativeBoundary>;

export function verifyCodexNativeBoundary(response: unknown, permissions: string): void {
  if (!response || typeof response !== 'object' || !('activePermissionProfile' in response)) {
    throw boundaryError();
  }
  const active = response.activePermissionProfile;
  if (!active || typeof active !== 'object' || !('id' in active) || active.id !== permissions) {
    throw boundaryError();
  }
}

function boundaryError(): Error {
  return new Error('CODEX_NATIVE_BOUNDARY_UNVERIFIED: Codex did not confirm the restricted project permission profile. Update Codex and configure a sandbox that enforces restricted reads; Kalio will not fall back to unrestricted native access.');
}
