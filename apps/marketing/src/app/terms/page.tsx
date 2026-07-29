import React from 'react';
import Link from 'next/link';
import type { Metadata } from 'next';
import { Container } from '@/components/layout/Container';
import { Section } from '@/components/layout/Section';
import { APP_CONFIG } from '@/config/app';

export const metadata: Metadata = {
    title: 'Terms of Service',
    description: `The terms that govern your use of ${APP_CONFIG.NAME}.`,
    alternates: { canonical: '/terms' },
};

export default function TermsPage() {
    return (
        <main>
            <Section className="py-20 md:py-32">
                <Container size="md">
                    <h1 className="text-4xl font-bold text-foreground mb-4">Terms of Service</h1>
                    <p className="text-sm text-muted-foreground mb-12">
                        Last updated: April 2026
                    </p>

                    <div className="prose prose-neutral dark:prose-invert max-w-none space-y-8">
                        <section>
                            <h2 className="text-2xl font-bold text-foreground">Acceptance of Terms</h2>
                            <p className="text-muted-foreground leading-relaxed">
                                By using {APP_CONFIG.NAME}, you agree to these terms. If you don&apos;t agree, please don&apos;t use the service.
                            </p>
                        </section>

                        <section>
                            <h2 className="text-2xl font-bold text-foreground">The Service</h2>
                            <p className="text-muted-foreground leading-relaxed">
                                {APP_CONFIG.NAME} is an engagement platform that enables content creators to collect audio responses from their audience. Creators post prompts; audience members reply with voice recordings after verifying their phone number.
                            </p>
                        </section>

                        <section>
                            <h2 className="text-2xl font-bold text-foreground">Your Content</h2>
                            <ul className="list-disc pl-6 text-muted-foreground space-y-2">
                                <li>You retain ownership of audio recordings you create.</li>
                                <li>By submitting a reply, you grant the creator a license to use your recording in their content (podcasts, videos, social media).</li>
                                <li>You can delete your replies at any time through your account settings.</li>
                            </ul>
                        </section>

                        <section>
                            <h2 className="text-2xl font-bold text-foreground">Creator Responsibilities</h2>
                            <ul className="list-disc pl-6 text-muted-foreground space-y-2">
                                <li>Creators are responsible for how they use listener data collected through {APP_CONFIG.NAME}.</li>
                                <li>Creators must comply with applicable laws (including TCPA, GDPR, and CAN-SPAM) when contacting listeners.</li>
                                <li>Creators may not sell or transfer listener contact information to third parties for independent marketing purposes.</li>
                            </ul>
                        </section>

                        <section>
                            <h2 className="text-2xl font-bold text-foreground">Acceptable Use</h2>
                            <p className="text-muted-foreground leading-relaxed">
                                Don&apos;t use {APP_CONFIG.NAME} for anything illegal, harmful, or abusive. Don&apos;t spam creators with automated replies. Don&apos;t attempt to collect other users&apos; data without their consent. We may suspend accounts that violate these guidelines.
                            </p>
                        </section>

                        <section>
                            <h2 className="text-2xl font-bold text-foreground">Account Termination</h2>
                            <p className="text-muted-foreground leading-relaxed">
                                You can delete your account at any time from settings. We may suspend or terminate accounts that violate these terms. Upon deletion, your data is removed in accordance with our{' '}
                                <Link href="/privacy" className="text-primary underline">Privacy Policy</Link>.
                            </p>
                        </section>

                        <section>
                            <h2 className="text-2xl font-bold text-foreground">Changes to Terms</h2>
                            <p className="text-muted-foreground leading-relaxed">
                                We may update these terms. Continued use of the service after changes constitutes acceptance.
                            </p>
                        </section>

                        <section>
                            <h2 className="text-2xl font-bold text-foreground">Contact</h2>
                            <p className="text-muted-foreground leading-relaxed">
                                Questions? Reach us at{' '}
                                <a href={`mailto:${APP_CONFIG.SUPPORT_EMAIL}`} className="text-primary underline">{APP_CONFIG.SUPPORT_EMAIL}</a>.
                            </p>
                        </section>
                    </div>
                </Container>
            </Section>
        </main>
    );
}
