import { NotFoundException } from '@nestjs/common';

/** Test stub: every session lookup is unknown, so the T-17 launch guard lets the launch through. */
export const unknownSessions = { get: async (id: string): Promise<never> => { throw new NotFoundException(`Session not found: ${id}`); } };
