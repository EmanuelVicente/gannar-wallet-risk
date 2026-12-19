import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { parse } from '../../http/validate';
import type { SimulatorService } from './service';

/** Simulador de actividad (para probar el servicio sin hacer clic manualmente). */
export const simulatorRoutes =
  ({ sim }: { sim: SimulatorService }): FastifyPluginAsync =>
  async (r) => {
    r.get('/bo/simulator', async () => sim.status());
    r.post('/bo/simulator/start', async (req) => {
      const body = parse(
        z.object({
          players: z.number().int().min(5).max(500).default(60),
          ratePerSecond: z.number().min(1).max(150).default(25),
          durationSeconds: z.number().int().min(5).max(900).default(90),
        }),
        req.body ?? {},
      );
      return sim.start(body);
    });
    r.post('/bo/simulator/stop', async () => sim.stop());
  };
