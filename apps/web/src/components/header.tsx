import Link from 'next/link';
import type { ReactNode } from 'react';
import { Wordmark } from './ui';

export function Header({ active, right }: { active: 'player' | 'backoffice'; right?: ReactNode }) {
  const tab = (href: string, label: string, on: boolean) => (
    <Link
      href={href}
      className={`rounded-[6px] px-4 py-2 text-[13px] font-medium transition-colors ${
        on ? 'bg-brand-500 text-white' : 'text-ink-200 hover:bg-white/5'
      }`}
    >
      {label}
    </Link>
  );
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-foundation-750/95 backdrop-blur">
      <div className="mx-auto flex h-[68px] max-w-[1400px] items-center gap-6 px-5">
        <Link href="/" aria-label="Gannar — inicio">
          <Wordmark className="text-3xl" />
        </Link>
        <nav className="flex items-center gap-1 rounded-[8px] bg-foundation-400 p-1">
          {tab('/', 'Apostar', active === 'player')}
          {tab('/backoffice', 'Back office', active === 'backoffice')}
        </nav>
        <div className="ml-auto flex items-center gap-3">{right}</div>
      </div>
    </header>
  );
}
