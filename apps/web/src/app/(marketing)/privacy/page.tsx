import React from 'react';
import { Container } from '@/components/layout/Container';
import { Section } from '@/components/layout/Section';
import { APP_CONFIG } from '@/config/app';

export default function PrivacyPage() {
    return (
        <main>
            <Section className="py-20 md:py-32">
                <Container size="md">
                    <h1 className="text-4xl font-bold text-foreground mb-4">Privacy Policy</h1>
                    <p className="text-sm text-muted-foreground mb-12">
                        Last updated: April 2026
                    </p>

                    <div className="prose prose-neutral dark:prose-invert max-w-none space-y-8">
                        <section>
                            <h2 className="text-2xl font-bold text-foreground">Overview</h2>
                            <p className="text-muted-foreground leading-relaxed">
                                {APP_CONFIG.NAME} (&quot;we&quot;, &quot;us&quot;, &quot;our&quot;) is an engagement platform that enables content creators to collect voice responses from their audience. This policy explains what data we collect, how we use it, and your rights.
                            </p>
                        </section>

                        <section>
                            <h2 className="text-2xl font-bold text-foreground">What We Collect</h2>
                            <ul className="list-disc pl-6 text-muted-foreground space-y-2">
                                <li><strong className="text-foreground">Phone number</strong> — Used for SMS verification when submitting a voice reply. Your number is shared with the creator you are replying to.</li>
                                <li><strong className="text-foreground">Audio recordings</strong> — Voice replies you submit are stored and made available to the creator who posted the prompt.</li>
                                <li><strong className="text-foreground">Profile information</strong> — Display name, handle, and bio provided during onboarding.</li>
                                <li><strong className="text-foreground">Usage data</strong> — Standard analytics such as page views and feature usage to improve the product.</li>
                            </ul>
                        </section>

                        <section>
                            <h2 className="text-2xl font-bold text-foreground">How Creators Use Your Data</h2>
                            <p className="text-muted-foreground leading-relaxed">
                                When you reply to a creator&apos;s prompt, they receive your phone number and audio recording. Creators may use this information to contact you about their content, include your audio in their productions, or build audience relationships. We require creators to handle your data responsibly, but each creator is independently responsible for their use of your information.
                            </p>
                        </section>

                        <section>
                            <h2 className="text-2xl font-bold text-foreground">Your Rights</h2>
                            <p className="text-muted-foreground leading-relaxed">
                                You can request deletion of your account and associated data at any time from your account settings. You can download your data through the dashboard. If you have questions about your data, contact us at{' '}
                                <a href={`mailto:${APP_CONFIG.SUPPORT_EMAIL}`} className="text-primary underline">{APP_CONFIG.SUPPORT_EMAIL}</a>.
                            </p>
                        </section>

                        <section>
                            <h2 className="text-2xl font-bold text-foreground">Contact</h2>
                            <p className="text-muted-foreground leading-relaxed">
                                For privacy questions, contact{' '}
                                <a href={`mailto:${APP_CONFIG.SUPPORT_EMAIL}`} className="text-primary underline">{APP_CONFIG.SUPPORT_EMAIL}</a>.
                            </p>
                        </section>
                    </div>
                </Container>
            </Section>
        </main>
    );
}
