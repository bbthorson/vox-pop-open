import React from 'react';
import Link from 'next/link';
import type { Metadata } from 'next';
import { Target, Users, BarChart3, Database, ArrowRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Container } from '@/components/layout/Container';
import { Section } from '@/components/layout/Section';
import { APP_CONFIG } from '@/config/app';
import { marketingCopy } from '@/content/landingCopy';
import { getOrgPlans } from '@/content/plans';
import { Check, Clock } from 'lucide-react';

const iconMap = { Users, Target, Database, BarChart3 } as const;

const DESCRIPTION =
    'RSS tells you nothing about who is listening. Build a verified, first-party database of the fans who care enough to pick up the mic.';

export const metadata: Metadata = {
    title: 'For Networks',
    description: DESCRIPTION,
    alternates: { canonical: '/growth' },
    openGraph: { title: 'For Networks', description: DESCRIPTION, url: '/growth' },
};

export default function GrowthPage() {
    const { growth } = marketingCopy;
    const orgPlans = getOrgPlans();
    const businessPlan = orgPlans.find(p => p.id === 'business');

    return (
        <main>
            {/* Hero */}
            <Section className="py-20 md:py-32">
                <Container size="lg" className="text-center">
                    <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-primary/10 text-primary text-sm font-medium mb-8">
                        <BarChart3 className="h-4 w-4" />
                        {growth.hero.badge}
                    </div>

                    <h1 className="text-4xl md:text-5xl lg:text-6xl font-bold text-foreground mb-6 max-w-4xl mx-auto tracking-tight">
                        {growth.hero.headline}{' '}
                        <span className="text-muted-foreground">{growth.hero.headlineFaded}</span>
                    </h1>

                    <p className="text-xl text-muted-foreground mb-10 max-w-2xl mx-auto leading-relaxed">
                        {growth.hero.subheadline}
                    </p>

                    <div className="flex flex-col sm:flex-row gap-4 justify-center">
                        <Button size="lg" className="h-12 px-8 text-lg" asChild>
                            <Link href={`mailto:${APP_CONFIG.SALES_EMAIL}`}>
                                {growth.hero.cta}
                            </Link>
                        </Button>
                        <Button variant="outline" size="lg" className="h-12 px-8 text-lg" asChild>
                            <Link href="/">
                                {growth.hero.secondaryCta}
                            </Link>
                        </Button>
                    </div>
                </Container>
            </Section>

            {/* Value Props */}
            <Section variant="card" border>
                <Container size="lg">
                    <div className="grid md:grid-cols-3 gap-8">
                        {growth.valueProps.map((prop) => {
                            const Icon = iconMap[prop.icon as keyof typeof iconMap];
                            return (
                                <div
                                    key={prop.title}
                                    className="flex flex-col items-start bg-background border border-border p-8 rounded-2xl shadow-sm"
                                >
                                    <div className={`h-12 w-12 ${prop.iconBg} rounded-xl flex items-center justify-center mb-6`}>
                                        <Icon className="h-6 w-6" />
                                    </div>
                                    <h3 className="text-xl font-bold mb-3 text-foreground">{prop.title}</h3>
                                    <p className="text-muted-foreground leading-relaxed">{prop.description}</p>
                                </div>
                            );
                        })}
                    </div>
                </Container>
            </Section>

            {/* Team Features */}
            {businessPlan && (
                <Section border>
                    <Container size="md">
                        <h2 className="text-3xl font-bold text-center mb-4 text-foreground">
                            Built for teams
                        </h2>
                        <p className="text-center text-muted-foreground mb-12 max-w-xl mx-auto">
                            Everything creators get, plus the tools your team needs to collaborate.
                        </p>
                        <div className="grid sm:grid-cols-2 gap-4 max-w-2xl mx-auto">
                            {businessPlan.features
                                .filter(f => !orgPlans[0]?.features.slice(0, 7).some(ff => ff.label === f.label))
                                .filter(f => f.label !== businessPlan.features[0]?.label)
                                .slice(0, 12)
                                .map(feature => (
                                    <div key={feature.label} className="flex items-start gap-3 p-3 rounded-lg">
                                        {feature.comingSoon ? (
                                            <Clock className="h-4 w-4 text-muted-foreground flex-shrink-0 mt-0.5" />
                                        ) : (
                                            <Check className="h-4 w-4 text-primary flex-shrink-0 mt-0.5" />
                                        )}
                                        <div>
                                            <span className="text-sm font-medium text-foreground">{feature.label}</span>
                                            {feature.description && (
                                                <p className="text-xs text-muted-foreground mt-0.5">{feature.description}</p>
                                            )}
                                        </div>
                                    </div>
                                ))}
                        </div>
                        <div className="text-center mt-8">
                            <Button variant="outline" asChild>
                                <Link href="/pricing">
                                    View all plans
                                    <ArrowRight className="ml-2 h-4 w-4" />
                                </Link>
                            </Button>
                        </div>
                    </Container>
                </Section>
            )}

            {/* CTA */}
            <Section variant="muted" border>
                <Container size="sm" className="text-center">
                    <h2 className="text-3xl font-bold mb-4 text-foreground">{growth.cta.headline}</h2>
                    <p className="text-lg text-muted-foreground mb-8">{growth.cta.subheadline}</p>
                    <Button size="lg" className="px-10 h-14 text-lg" asChild>
                        <Link href={`mailto:${APP_CONFIG.SALES_EMAIL}`}>
                            {growth.cta.ctaText}
                            <ArrowRight className="ml-2 h-5 w-5" />
                        </Link>
                    </Button>
                </Container>
            </Section>
        </main>
    );
}
