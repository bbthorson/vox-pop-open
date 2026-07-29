import React from 'react';
import Link from 'next/link';
import Script from 'next/script';
import { Mic, Code, FileAudio, Inbox, Users, Share2, Globe, Check, ArrowRight, ChevronDown } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Container } from '@/components/layout/Container';
import { Section } from '@/components/layout/Section';
import BetaBadge from '@/components/features/landing/BetaBadge';
import { APP_CONFIG } from '@/config/app';
import { marketingCopy } from '@/content/landingCopy';
import { getIndividualPlans } from '@/content/plans';

const DEMO_HANDLE = process.env.NEXT_PUBLIC_DEMO_HANDLE || '';
const DEMO_PROMPT_ID = process.env.NEXT_PUBLIC_DEMO_PROMPT_ID || '';

const iconMap = { Mic, Code, FileAudio, Inbox, Users, Share2 } as const;

export default function HomePage() {
    const hasDemo = DEMO_HANDLE && DEMO_PROMPT_ID;
    const { hero, howItWorks, features, ethos, faq, finalCta } = marketingCopy;
    const individualPlans = getIndividualPlans();

    return (
        <main>
            {/* Hero */}
            <Section className="pt-12 md:pt-20 pb-16 md:pb-24">
                <Container size="lg" className="flex flex-col lg:flex-row items-center gap-12 lg:gap-16">
                    <div className="flex-1 w-full max-w-2xl">
                        <div className="mb-6">
                            <BetaBadge />
                        </div>
                        <h1 className="text-4xl md:text-5xl lg:text-6xl font-bold text-foreground mb-6 tracking-tight">
                            {hero.headline}
                        </h1>
                        <p className="text-lg md:text-xl text-muted-foreground mb-8 max-w-lg">
                            {hero.subheadline}
                        </p>
                        {/* Plain <a>, not <Link> — ctaHref is an absolute URL on
                            the app origin, which next/link would try to treat as
                            a client-side route. Same pattern as SiteHeader. */}
                        <Button asChild size="lg" className="px-8">
                            <a href={hero.ctaHref}>{hero.cta}</a>
                        </Button>
                    </div>

                    {hasDemo && (
                        <div className="w-full max-w-sm lg:max-w-md flex-shrink-0">
                            <div className="rounded-2xl overflow-hidden shadow-sm border border-border">
                                {/* Load the widget from the embed origin — its iframe target
                                    derives from this script's origin, so it frames the cookie-less,
                                    frame-anywhere embed app (not prompts., which refuses third-party
                                    frames). See APP_CONFIG.EMBED_BASE_URL. */}
                                <Script src={`${APP_CONFIG.EMBED_BASE_URL}/${APP_CONFIG.WIDGET_SCRIPT}`} strategy="lazyOnload" />
                                {/* @ts-expect-error -- React doesn't have types for custom elements */}
                                <vox-pop-prompt handle={DEMO_HANDLE} prompt-id={DEMO_PROMPT_ID} height="500px" />
                            </div>
                            <p className="text-xs text-muted-foreground mt-3 text-center">
                                This is a live {APP_CONFIG.NAME} embed. Try it!
                            </p>
                        </div>
                    )}
                </Container>
            </Section>

            {/* How It Works */}
            <Section variant="muted" border>
                <Container size="lg">
                    <h2 className="text-3xl md:text-4xl font-bold text-center mb-4 text-foreground">
                        {howItWorks.title}
                    </h2>
                    <p className="text-center text-muted-foreground mb-12 md:mb-16 max-w-xl mx-auto">
                        {howItWorks.subtitle}
                    </p>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-8 md:gap-12">
                        {howItWorks.steps.map((step) => {
                            const Icon = iconMap[step.icon as keyof typeof iconMap];
                            return (
                                <div key={step.number} className="flex flex-col items-center text-center">
                                    <div className="relative mb-6">
                                        <div className="bg-primary/10 text-primary rounded-2xl h-16 w-16 flex items-center justify-center">
                                            <Icon className="h-7 w-7" />
                                        </div>
                                        <span className="absolute -top-2 -right-2 text-xs font-bold text-primary bg-background border border-primary/20 rounded-full h-6 w-6 flex items-center justify-center">
                                            {step.number}
                                        </span>
                                    </div>
                                    <h3 className="font-semibold text-lg mb-2 text-foreground">{step.title}</h3>
                                    <p className="text-muted-foreground text-sm leading-relaxed max-w-xs">{step.description}</p>
                                </div>
                            );
                        })}
                    </div>
                </Container>
            </Section>

            {/* Features */}
            <Section border>
                <Container size="lg">
                    <h2 className="text-3xl md:text-4xl font-bold text-center mb-4 text-foreground">
                        {features.title}
                    </h2>
                    <p className="text-center text-muted-foreground mb-12 md:mb-16 max-w-2xl mx-auto">
                        {features.subtitle}
                    </p>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6 md:gap-8">
                        {features.items.map((feature) => {
                            const Icon = iconMap[feature.icon as keyof typeof iconMap];
                            return (
                                <div key={feature.title} className="flex gap-4 p-6 rounded-2xl border border-border bg-card/50">
                                    <div className="bg-primary/10 text-primary rounded-xl h-12 w-12 flex items-center justify-center flex-shrink-0">
                                        <Icon className="h-6 w-6" />
                                    </div>
                                    <div>
                                        <h3 className="font-semibold text-foreground mb-1">{feature.title}</h3>
                                        <p className="text-sm text-muted-foreground leading-relaxed">{feature.description}</p>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </Container>
            </Section>

            {/* Pricing Preview (Individual Plans) */}
            <Section variant="muted" border>
                <Container size="lg">
                    <h2 className="text-3xl md:text-4xl font-bold text-center mb-4 text-foreground">
                        Simple, transparent pricing
                    </h2>
                    <p className="text-center text-muted-foreground mb-12 max-w-xl mx-auto">
                        Start free. Upgrade when you need more.
                    </p>
                    <div className="grid md:grid-cols-2 gap-8 max-w-3xl mx-auto">
                        {individualPlans.map((plan) => {
                            const isFreeTier = plan.id === 'free';
                            const displayFeatures = isFreeTier
                                ? plan.features.filter(f => f.included)
                                : plan.features.filter(f => !individualPlans[0].features.some(ff => ff.label === f.label));

                            return (
                                <div key={plan.id} className={`rounded-2xl border-2 p-6 md:p-8 ${isFreeTier ? 'border-primary bg-background' : 'border-border bg-card/50'}`}>
                                    {plan.badge && (
                                        <span className={`inline-block text-xs font-bold px-2 py-0.5 rounded mb-4 ${isFreeTier ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'}`}>
                                            {plan.badge}
                                        </span>
                                    )}
                                    <h3 className="text-2xl font-bold text-foreground mb-1">{plan.name}</h3>
                                    <p className="text-sm text-muted-foreground mb-4">{plan.tagline}</p>
                                    {plan.price ? (
                                        <div className="mb-6">
                                            <span className="text-3xl font-bold text-foreground">{plan.price}</span>
                                            {plan.period && <span className="text-muted-foreground">/{plan.period}</span>}
                                        </div>
                                    ) : (
                                        <p className="text-muted-foreground mb-6">Coming soon</p>
                                    )}
                                    {!isFreeTier && (
                                        <p className="text-sm text-muted-foreground mb-3">Everything in Free, plus:</p>
                                    )}
                                    <ul className="space-y-2 mb-6">
                                        {displayFeatures.map(f => (
                                            <li key={f.label} className="flex items-start gap-2">
                                                <Check className={`h-4 w-4 flex-shrink-0 mt-0.5 ${isFreeTier ? 'text-primary' : 'text-muted-foreground'}`} />
                                                <span className={`text-sm ${isFreeTier ? '' : 'text-muted-foreground'}`}>{f.label}</span>
                                            </li>
                                        ))}
                                    </ul>
                                    {plan.ctaHref ? (
                                        <Button asChild className="w-full" variant={isFreeTier ? 'default' : 'outline'}>
                                            <a href={plan.ctaHref}>{plan.cta}</a>
                                        </Button>
                                    ) : (
                                        <Button className="w-full" variant="outline" disabled>{plan.cta}</Button>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                    <p className="text-center mt-8">
                        <Link href="/pricing" className="text-sm text-muted-foreground hover:text-foreground transition-colors">
                            View all plans including teams and enterprise
                            <ArrowRight className="inline ml-1 h-3 w-3" />
                        </Link>
                    </p>
                </Container>
            </Section>

            {/* Ethos */}
            <Section border>
                <Container size="sm" className="text-center">
                    <Globe className="h-10 w-10 mx-auto mb-6 text-muted-foreground" />
                    <h2 className="text-3xl font-bold mb-4 text-foreground">{ethos.title}</h2>
                    <p className="text-lg text-muted-foreground leading-relaxed">{ethos.description}</p>
                </Container>
            </Section>

            {/* FAQ */}
            <Section variant="muted" border>
                <Container size="md">
                    <h2 className="text-3xl font-bold text-center mb-12 text-foreground">
                        Frequently asked questions
                    </h2>
                    <div className="space-y-0 divide-y divide-border max-w-2xl mx-auto">
                        {faq.map((item) => (
                            <details key={item.question} className="group py-5">
                                <summary className="flex items-center justify-between cursor-pointer list-none">
                                    <span className="font-medium text-foreground pr-4">{item.question}</span>
                                    <ChevronDown className="h-4 w-4 text-muted-foreground flex-shrink-0 transition-transform group-open:rotate-180" />
                                </summary>
                                <p className="text-sm text-muted-foreground mt-3 leading-relaxed pr-8">
                                    {item.answer}
                                </p>
                            </details>
                        ))}
                    </div>
                </Container>
            </Section>

            {/* Final CTA */}
            <Section border className="py-16 md:py-24">
                <Container size="sm" className="text-center">
                    <h2 className="text-3xl md:text-4xl font-bold mb-4 text-foreground">{finalCta.headline}</h2>
                    <p className="text-lg text-muted-foreground mb-8">{finalCta.subheadline}</p>
                    <Button asChild size="lg" className="px-10">
                        <a href={finalCta.ctaHref}>{finalCta.cta}</a>
                    </Button>
                </Container>
            </Section>
        </main>
    );
}
