import React from 'react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { ArrowLeft } from 'lucide-react';
import { Container } from '@/components/layout/Container';
import { Section } from '@/components/layout/Section';
import { APP_CONFIG } from '@/config/app';
import { helpArticles, getHelpArticle } from '@/content/helpCopy';

interface HelpArticleParams {
    params: Promise<{ slug: string }>;
}

// Statically render every article slug at build time.
export function generateStaticParams() {
    return helpArticles.map((article) => ({ slug: article.slug }));
}

export async function generateMetadata({ params }: HelpArticleParams): Promise<Metadata> {
    const { slug } = await params;
    const article = getHelpArticle(slug);
    // Bare titles — the root layout's `template` appends the brand.
    if (!article) return { title: 'Help Center' };
    // ...unless the article title already says "Vox Pop" (e.g. "Getting started
    // with Vox Pop"), in which case `absolute` opts out of the template so the
    // brand isn't repeated. The H1 keeps the fuller phrasing either way.
    const title = article.title.includes(APP_CONFIG.NAME)
        ? { absolute: `${article.title} · ${APP_CONFIG.NAME} Help` }
        : article.title;
    return {
        title,
        description: article.summary,
        alternates: { canonical: `/help/${slug}` },
        openGraph: {
            title: article.title,
            siteName: APP_CONFIG.NAME,
            description: article.summary,
            url: `/help/${slug}`,
        },
    };
}

export default async function HelpArticlePage({ params }: HelpArticleParams) {
    const { slug } = await params;
    const article = getHelpArticle(slug);
    if (!article) notFound();

    return (
        <main>
            <Section className="py-16 md:py-24">
                <Container size="md">
                    <Link
                        href="/help"
                        className="mb-8 inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
                    >
                        <ArrowLeft className="h-4 w-4" /> Help Center
                    </Link>

                    <h1 className="text-4xl font-bold text-foreground mb-4">{article.title}</h1>
                    <p className="text-lg text-muted-foreground leading-relaxed mb-12">
                        {article.intro}
                    </p>

                    <div className="prose prose-neutral dark:prose-invert max-w-none space-y-8">
                        {article.sections.map((section) => (
                            <section key={section.heading}>
                                <h2 className="text-2xl font-bold text-foreground">{section.heading}</h2>
                                {section.body?.map((paragraph, i) => (
                                    <p key={i} className="text-muted-foreground leading-relaxed">
                                        {paragraph}
                                    </p>
                                ))}
                                {section.list && (
                                    <ul className="list-disc pl-6 text-muted-foreground space-y-2">
                                        {section.list.map((item, i) => (
                                            <li key={i}>{item}</li>
                                        ))}
                                    </ul>
                                )}
                            </section>
                        ))}
                    </div>

                    <div className="mt-16 border-t border-border pt-8 text-sm text-muted-foreground">
                        Still have questions? Email{' '}
                        <a href={`mailto:${APP_CONFIG.SUPPORT_EMAIL}`} className="text-primary underline">
                            {APP_CONFIG.SUPPORT_EMAIL}
                        </a>
                        , or browse the rest of the{' '}
                        <Link href="/help" className="text-primary underline">
                            Help Center
                        </Link>
                        .
                    </div>
                </Container>
            </Section>
        </main>
    );
}
