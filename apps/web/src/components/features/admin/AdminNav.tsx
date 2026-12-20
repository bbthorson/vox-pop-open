'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@vox-pop/ui/lib/utils';

const ADMIN_NAV = [
    { href: '/admin', label: 'Overview' },
    { href: '/admin/users', label: 'Users' },
    { href: '/admin/content', label: 'Content' },
    { href: '/admin/reports', label: 'Reports' },
    { href: '/admin/ops', label: 'Ops' },
    { href: '/admin/processing', label: 'Processing' },
    { href: '/admin/audit', label: 'Audit' },
] as const;

export function AdminNav() {
    const pathname = usePathname();

    return (
        <nav aria-label="Admin" className="border-b border-border bg-card">
            <ul className="mx-auto flex max-w-6xl gap-1 px-4">
                {ADMIN_NAV.map((item) => {
                    const isActive =
                        item.href === '/admin'
                            ? pathname === '/admin'
                            : pathname === item.href || pathname.startsWith(`${item.href}/`);
                    return (
                        <li key={item.href}>
                            <Link
                                href={item.href}
                                aria-current={isActive ? 'page' : undefined}
                                className={cn(
                                    'inline-block border-b-2 px-3 py-2 text-sm transition-colors',
                                    isActive
                                        ? 'border-primary font-semibold text-foreground'
                                        : 'border-transparent text-muted-foreground hover:text-foreground hover:bg-muted/50 rounded-t-sm',
                                )}
                            >
                                {item.label}
                            </Link>
                        </li>
                    );
                })}
            </ul>
        </nav>
    );
}
