import React from 'react';
import Link from 'next/link';
import { Rss, Code, Globe, Fingerprint, ArrowRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Container } from '@/components/layout/Container';
import { Section } from '@/components/layout/Section';
import { marketingCopy } from '@/content/landingCopy';

const iconMap = { Rss, Code, Globe, Fingerprint } as const;

export default function OpenPage() {
    const { open } = marketingCopy;

    return (
        <main>
            {/* Hero */}
            <Section className="py-20 md:py-32">
                <Container size="lg" className="text-center">
                    <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-primary/10 text-primary text-sm font-medium mb-8">
                        <Globe className="h-4 w-4" />
                        {open.hero.badge}
                    </div>

                    <h1 className="text-4xl md:text-5xl lg:text-6xl font-bold text-foreground mb-6 max-w-4xl mx-auto tracking-tight">
                        {open.hero.headline}{' '}
                        <span className="text-muted-foreground">{open.hero.headlineFaded}</span>
                    </h1>

                    <p className="text-xl text-muted-foreground mb-10 max-w-2xl mx-auto leading-relaxed">
                        {open.hero.subheadline}
                    </p>

                    <div className="flex flex-col sm:flex-row gap-4 justify-center">
                        <Button size="lg" className="h-12 px-8 text-lg" asChild>
                            <Link href={open.hero.ctaHref}>
                                {open.hero.cta}
                            </Link>
                        </Button>
                        <Button variant="outline" size="lg" className="h-12 px-8 text-lg" asChild>
                            <Link href={open.hero.secondaryCtaHref}>
                                {open.hero.secondaryCta}
                            </Link>
                        </Button>
                    </div>
                </Container>
            </Section>

            {/* Pillars */}
            <Section variant="card" border>
                <Container size="lg">
                    <div className="grid md:grid-cols-2 gap-8">
                        {open.pillars.map((pillar) => {
                            const Icon = iconMap[pillar.icon as keyof typeof iconMap];
                            return (
                                <div
                                    key={pillar.title}
                                    className="flex flex-col items-start bg-background border border-border p-8 rounded-2xl shadow-sm"
                                >
                                    <div className={`h-12 w-12 ${pillar.iconBg} rounded-xl flex items-center justify-center mb-6`}>
                                        <Icon className="h-6 w-6" />
                                    </div>
                                    <h3 className="text-xl font-bold mb-3 text-foreground">{pillar.title}</h3>
                                    <p className="text-muted-foreground leading-relaxed">{pillar.description}</p>
                                </div>
                            );
                        })}
                    </div>
                </Container>
            </Section>

            {/* Open Core */}
            <Section border>
                <Container size="md" className="text-center">
                    <h2 className="text-3xl font-bold mb-4 text-foreground">
                        {open.openCore.title}
                    </h2>
                    <p className="text-lg text-muted-foreground leading-relaxed max-w-2xl mx-auto">
                        {open.openCore.description}
                    </p>
                </Container>
            </Section>

            {/* CTA */}
            <Section variant="muted" border>
                <Container size="sm" className="text-center">
                    <h2 className="text-3xl font-bold mb-4 text-foreground">{open.cta.headline}</h2>
                    <p className="text-lg text-muted-foreground mb-8">{open.cta.subheadline}</p>
                    <Button size="lg" className="px-10 h-14 text-lg" asChild>
                        <Link href="/login">
                            Get Started
                            <ArrowRight className="ml-2 h-5 w-5" />
                        </Link>
                    </Button>
                </Container>
            </Section>
        </main>
    );
}
