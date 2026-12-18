import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { LEVEL_LABEL, type Level } from '@/lib/format';

export function Wordmark({ className = '' }: { className?: string }) {
  return (
    <span className={`font-semibold italic tracking-tight text-ink-50 ${className}`} style={{ fontFamily: 'Georgia, "Times New Roman", serif' }}>
      Gannar
    </span>
  );
}

type Variant = 'primary' | 'go' | 'outline' | 'ghost' | 'danger' | 'sport';
const variants: Record<Variant, string> = {
  primary: 'bg-brand-500 hover:bg-brand-450 text-white',
  go: 'bg-go-400 hover:bg-go-350 text-foundation-900',
  outline: 'bg-brand-500/10 hover:bg-brand-500/15 border border-brand-500/30 text-ink-50',
  ghost: 'bg-transparent hover:bg-white/5 text-ink-200',
  danger: 'bg-danger-500/90 hover:bg-danger-500 text-white',
  sport: 'bg-sport-400 hover:bg-sport-300 text-foundation-900',
};

export function Button({
  variant = 'primary',
  size = 'md',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' | 'lg' }) {
  const sizes = { sm: 'h-7 px-3 text-xs', md: 'h-9 px-5 text-[13px]', lg: 'h-11 px-6 text-sm' };
  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center gap-2 rounded-[6px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${sizes[size]} ${variants[variant]} ${className}`}
    />
  );
}

export function Card({ children, className = '', title, right }: { children: ReactNode; className?: string; title?: ReactNode; right?: ReactNode }) {
  return (
    <section className={`rounded-gn border border-line bg-foundation-700 ${className}`}>
      {(title || right) && (
        <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
          <h2 className="text-[13px] font-semibold text-ink-100">{title}</h2>
          {right}
        </header>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

const levelStyle: Record<Level, string> = {
  LOW: 'bg-go-400/15 text-go-350 border-go-400/30',
  MEDIUM: 'bg-prize-500/15 text-prize-500 border-prize-500/30',
  HIGH: 'bg-sport-400/15 text-sport-300 border-sport-400/30',
  BLOCKED: 'bg-danger-500/15 text-danger-300 border-danger-500/40',
};

export function LevelBadge({ level }: { level: string }) {
  const l = (level in LEVEL_LABEL ? level : 'LOW') as Level;
  return (
    <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${levelStyle[l]}`}>
      {LEVEL_LABEL[l]}
    </span>
  );
}

export function DecisionBadge({ decision }: { decision: string }) {
  const ok = decision === 'ACCEPTED';
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
        ok ? 'border-go-400/30 bg-go-400/15 text-go-350' : 'border-danger-500/40 bg-danger-500/15 text-danger-300'
      }`}
    >
      {ok ? 'Aceptada' : 'Rechazada'}
    </span>
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'go' | 'danger' | 'prize' }) {
  const color = tone === 'go' ? 'text-go-350' : tone === 'danger' ? 'text-danger-300' : tone === 'prize' ? 'text-prize-500' : 'text-ink-50';
  return (
    <div className="rounded-gn border border-line bg-foundation-800 p-4">
      <div className="text-[11px] font-medium uppercase tracking-wide text-ink-400">{label}</div>
      <div className={`mt-1 text-2xl font-semibold tabular-nums ${color}`}>{value}</div>
      {hint && <div className="mt-1 text-xs text-ink-400">{hint}</div>}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-gn border border-dashed border-line px-4 py-8 text-center text-sm text-ink-400">{children}</div>;
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return <div className="rounded-[6px] border border-danger-500/40 bg-danger-500/10 px-3 py-2 text-xs text-danger-300">{children}</div>;
}

export function SignalChips({ signals }: { signals: { code: string; message: string; points: number; scope?: string }[] }) {
  if (!signals?.length) return <span className="text-xs text-ink-400">Sin señales</span>;
  return (
    <div className="flex flex-wrap gap-1.5">
      {signals.map((s) => (
        <span
          key={s.code}
          title={s.message}
          className="inline-flex items-center gap-1 rounded-[6px] border border-line bg-foundation-400 px-2 py-0.5 text-[11px] text-ink-100"
        >
          {s.code}
          <b className="text-prize-500">+{s.points}</b>
        </span>
      ))}
    </div>
  );
}
