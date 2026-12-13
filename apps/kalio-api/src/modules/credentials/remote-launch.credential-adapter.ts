import { Injectable } from '@nestjs/common';
import type { RemoteLaunchApiCredential, RemoteLaunchCredentialPort } from '@kalio/types';
import { CredentialsService } from './credentials.service';

/** Exposes only id, provider and model of launchable credentials; never keys or endpoints. */
@Injectable()
export class RemoteLaunchCredentialAdapter implements RemoteLaunchCredentialPort {
  constructor(private readonly credentials: CredentialsService) {}

  async listApiCredentials(): Promise<RemoteLaunchApiCredential[]> {
    const result: RemoteLaunchApiCredential[] = [];
    for (const credential of await this.credentials.findAll()) {
      if (credential.model && credential.provider !== 'mock') result.push({ id: credential.id, provider: credential.provider, model: credential.model });
    }
    return result;
  }
}
