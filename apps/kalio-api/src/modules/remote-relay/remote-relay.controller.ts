import { Controller, Post, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { RemoteRelayControlGuard } from './remote-relay-control.guard';
import { RemoteRelayService } from './remote-relay.service';

@Controller('remote-relay')
@UseGuards(RemoteRelayControlGuard)
export class RemoteRelayController {
  constructor(private readonly relay: RemoteRelayService) {}
  @Post('pairing')
  async createPairing(): Promise<{ code: string; expiresAt: number }> {
    try {
      return await this.relay.createPairing();
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'REMOTE_RELAY_OFFLINE') throw new ServiceUnavailableException('Kalio is not connected to the relay. Check the KALIO_REMOTE_RELAY_* settings and the API log.');
      if (code === 'PAIRING_TIMEOUT') throw new ServiceUnavailableException('The relay did not return a pairing code. Try again.');
      throw error;
    }
  }
}
