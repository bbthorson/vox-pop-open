import React from 'react';
import Link from 'next/link';
import type { Metadata } from 'next';
import {
    Rocket,
    Mic,
    Inbox,
    Users,
    Code,
    Share2,
    CreditCard,
    ArrowRight,
    type LucideIcon,
} from 'lucide-react';
import { Container } from '@/components/layout/Container';
import { Section } from '@/components/layout/Section';
import { APP_CONFIG } from '@/config/app';
import { helpArticles, helpIntro, type HelpIcon } from '@/content/helpCopy';

// Bare title: the root layout's `template` appends "| Vox Pop". Including the
// brand here too produced "Help Center · Vox Pop | Vox Pop".
export const metadata: Metadata = {
    title: 'Help Center',
    description: helpIntro.subtitle,
    alternates: { canonical: '/help' },
    openGraph: { title: 'Help Center', description: helpIntro.subtitle, url: '/help' },
};

const ICONS: Record<HelpIcon, LucideIcon> = {
    Rocket,
    Mic,
    Inbox,
    Users,
    Code,
    Share2,
    CreditCard,
};

export default function HelpIndexPage() {
    return (
        <main>
            <Section className="py-20 md:py-28">
                <Container size="lg">
                    <h1 className="text-4xl font-bold text-foreground mb-4">{helpIntro.title}</h1>
                    <p className="text-lg text-muted-foreground max-w-2xl mb-12">
                        {helpIntro.subtitle}
                    </p>

                    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                        {helpArticles.map((article) => {
                            const Icon = ICONS[article.icon];
                            return (
                                <Link
                                    key={article.slug}
                                    href={`/help/${article.slug}`}
                                    className="group flex flex-col gap-3 rounded-xl border border-border bg-card p-6 transition-colors hover:border-primary/50 hover:bg-muted/40"
                                >
                                    <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10 text-primary">
                                        <Icon className="h-5 w-5" />
                                    </span>
                                    <span className="font-semibold text-foreground">{article.title}</span>
                                    <span className="text-sm text-muted-foreground leading-relaxed">
                                        {article.summary}
                                    </span>
                                    <span className="mt-auto inline-flex items-center gap-1 text-sm font-medium text-primary opacity-0 transition-opacity group-hover:opacity-100">
                                        Read <ArrowRight className="h-4 w-4" />
                                    </span>
                                </Link>
                            );
                        })}
                    </div>

                    <p className="mt-12 text-sm text-muted-foreground">
                        Building on Vox Pop? The full API reference and self-hosting guide live on
                        the{' '}
                        <a
                            href={APP_CONFIG.DOCS_URL}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-primary underline"
                        >
                            developer docs site
                        </a>
                        . Still need a hand? Email{' '}
                        <a href={`mailto:${APP_CONFIG.SUPPORT_EMAIL}`} className="text-primary underline">
                            {APP_CONFIG.SUPPORT_EMAIL}
                        </a>
                        .
                    </p>
                </Container>
            </Section>
        </main>
    );
}
