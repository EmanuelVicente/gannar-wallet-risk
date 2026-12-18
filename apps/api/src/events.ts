/**
 * Partidos y cuotas simulados para el front del jugador.
 * Cada llamada devuelve un partido (a elección o al azar) con cuotas que varían un poco,
 * como si el proveedor de cuotas se actualizara al recargar.
 */

interface Fixture {
  eventId: string;
  league: string;
  home: string;
  away: string;
  live: boolean;
  base: { home: number; draw: number; away: number; over25: number; under25: number; btsYes: number; btsNo: number };
}

const FIXTURES: Fixture[] = [
  {
    eventId: 'E-55',
    league: 'Liga Profesional Argentina',
    home: 'Boca Juniors',
    away: 'River Plate',
    live: false,
    base: { home: 2.3, draw: 3.1, away: 3.05, over25: 1.95, under25: 1.85, btsYes: 1.8, btsNo: 2.0 },
  },
  {
    eventId: 'E-71',
    league: 'Copa Libertadores',
    home: 'Palmeiras',
    away: 'Flamengo',
    live: true,
    base: { home: 2.6, draw: 3.0, away: 2.75, over25: 4.0, under25: 1.22, btsYes: 2.3, btsNo: 1.6 },
  },
  {
    eventId: 'E-88',
    league: 'LaLiga',
    home: 'Real Madrid',
    away: 'FC Barcelona',
    live: false,
    base: { home: 2.2, draw: 3.6, away: 3.0, over25: 1.6, under25: 2.3, btsYes: 1.55, btsNo: 2.4 },
  },
  {
    eventId: 'E-92',
    league: 'Premier League',
    home: 'Manchester City',
    away: 'Arsenal',
    live: true,
    base: { home: 1.85, draw: 3.9, away: 4.0, over25: 1.7, under25: 2.1, btsYes: 1.65, btsNo: 2.2 },
  },
  {
    eventId: 'E-97',
    league: 'Serie A',
    home: 'Inter',
    away: 'Juventus',
    live: false,
    base: { home: 2.05, draw: 3.2, away: 3.7, over25: 2.05, under25: 1.75, btsYes: 1.9, btsNo: 1.9 },
  },
];

const jitter = (v: number) => {
  const j = 1 + (Math.random() - 0.5) * 0.1; // +-5%
  return Math.max(1.05, Math.round(v * j * 100) / 100).toFixed(2);
};

export interface MatchOutcome {
  key: string;
  label: string;
  /** Texto exacto que se envía como `market` en la selección (incluye el resultado elegido). */
  market: string;
  odds: string;
}

export interface Match {
  eventId: string;
  league: string;
  home: string;
  away: string;
  isLive: boolean;
  kickoff: string;
  markets: { name: string; outcomes: MatchOutcome[] }[];
}

export function generateMatch(eventId?: string): Match {
  const f = (eventId && FIXTURES.find((x) => x.eventId === eventId)) || FIXTURES[Math.floor(Math.random() * FIXTURES.length)]!;
  const b = f.base;
  const mk = (name: string, items: [string, string, number][]) => ({
    name,
    outcomes: items.map(([key, label, odds]) => ({
      key,
      label,
      // `market` lleva el resultado elegido: la exposición de la casa se controla por resultado.
      market: `${name}: ${label}`,
      odds: jitter(odds),
    })),
  });
  return {
    eventId: f.eventId,
    league: f.league,
    home: f.home,
    away: f.away,
    isLive: f.live,
    // En vivo: empezó hace 37 minutos. Si no: empieza en una hora.
    kickoff: new Date(Date.now() + (f.live ? -37 : 60) * 60_000).toISOString(),
    markets: [
      mk('Ganador del partido', [
        ['home', f.home, b.home],
        ['draw', 'Empate', b.draw],
        ['away', f.away, b.away],
      ]),
      mk('Más de 2.5 goles', [
        ['over', 'Más de 2.5', b.over25],
        ['under', 'Menos de 2.5', b.under25],
      ]),
      mk('Ambos equipos anotan', [
        ['yes', 'Sí', b.btsYes],
        ['no', 'No', b.btsNo],
      ]),
    ],
  };
}

export const FIXTURE_IDS = FIXTURES.map((f) => f.eventId);
