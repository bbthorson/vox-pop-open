import React from 'react';
import type { Metadata } from 'next';
import { Container } from '@/components/layout/Container';
import { Section } from '@/components/layout/Section';
import PricingPreview from '@/components/features/landing/PricingPreview';
import { marketingCopy } from '@/content/landingCopy';
import { ChevronDown } from 'lucide-react';

const DESCRIPTION =
    'Start free with unlimited prompts, replies, and the embeddable widget. Creator Pro and team plans are on the way.';

// Bare title — the root layout's `template` appends the brand.
export const metadata: Metadata = {
    title: 'Pricing',
    description: DESCRIPTION,
    alternates: { canonical: '/pricing' },
    openGraph: { title: 'Pricing', description: DESCRIPTION, url: '/pricing' },
};

export default function PricingPage() {
    const { faq } = marketingCopy;

    return (
        <main>
            {/* Header */}
            <Section className="pt-12 md:pt-20 pb-16 md:pb-24">
                <Container size="lg">
                    <h1 className="text-4xl md:text-5xl font-bold text-center mb-4 text-foreground tracking-tight">
                        Simple, transparent pricing
                    </h1>
                    <p className="text-center text-xl text-muted-foreground mb-16 max-w-2xl mx-auto">
                        Start free and upgrade as you grow. No hidden fees, no surprises.
                    </p>

                    <PricingPreview />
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
        </main>
    );
}
