import type { FastifyPluginAsync } from 'fastify';
import { FIXTURE_IDS, generateMatch } from './fixtures';

/** Partidos y cuotas simulados para la vista del jugador. */
export const eventsRoutes: FastifyPluginAsync = async (r) => {
  r.get<{ Querystring: { eventId?: string } }>('/events', async (req) => {
    const eventId = req.query.eventId && FIXTURE_IDS.includes(req.query.eventId) ? req.query.eventId : undefined;
    return generateMatch(eventId);
  });
  r.get('/events/all', async () => FIXTURE_IDS.map((id) => generateMatch(id)));
};
