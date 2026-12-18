import { Button, Card, DecisionBadge, LevelBadge, ReasonList, SignalChips } from '@/components/ui';
import { money } from '@/lib/format';
import type { Attempt } from '@/types/player';

interface Props {
  attempt: Attempt;
  busy: boolean;
  onResend: (times: number) => void;
}

export function WalletResponse({ attempt, busy, onResend }: Props) {
  const { response } = attempt;
  return (
    <Card title="Respuesta de la billetera" right={<DecisionBadge decision={response.decision} />}>
      <div className="space-y-3 text-[13px]">
        <div className="flex items-center justify-between">
          <span className="text-ink-300">Nivel de riesgo aplicado</span>
          <LevelBadge level={response.riskLevel} />
        </div>
        {response.reasons.length > 0 && <ReasonList reasons={response.reasons} className="space-y-1.5" />}
        {response.signals.length > 0 && (
          <div>
            <div className="mb-1 text-xs text-ink-400">Señales detectadas</div>
            <SignalChips signals={response.signals} />
          </div>
        )}
        <div className="grid grid-cols-2 gap-2 rounded-[8px] bg-foundation-800 p-3 text-xs">
          <div>
            <div className="text-ink-400">Disponible antes</div>
            <div className="font-semibold tabular-nums">{money(attempt.balanceBefore)}</div>
          </div>
          <div>
            <div className="text-ink-400">Disponible ahora</div>
            <div className="font-semibold tabular-nums">{money(response.available)}</div>
          </div>
        </div>
        {response.decision === 'REJECTED' && <p className="text-xs text-go-350">Rechazada: el saldo quedó intacto.</p>}
        {attempt.repeats && (
          <p className="rounded-[6px] bg-brand-500/10 px-3 py-2 text-xs text-brand-300">
            Reenvié la misma solicitud {attempt.repeats.total} veces en paralelo: {attempt.repeats.replayed} respuestas fueron reintentos reconocidos y el
            dinero se movió una sola vez.
          </p>
        )}
        <div className="flex gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => onResend(1)}>
            Reenviar solicitud
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => onResend(10)}>
            Reenviar ×10 en paralelo
          </Button>
        </div>
        <div className="text-[11px] text-ink-400">
          reserveId {attempt.body.reserveId}
          {response.replayed && ' · respuesta guardada (replayed)'}
        </div>
      </div>
    </Card>
  );
}
