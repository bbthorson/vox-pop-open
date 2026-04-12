'use client';

import dynamic from 'next/dynamic';
import { APP_CONFIG } from '@/config/app';

const ApiDocsClient = dynamic(
    () => import('./ApiDocsClient'),
    {
        ssr: false,
        loading: () => (
            <div className="flex items-center justify-center min-h-[50vh] bg-background">
                <div className="text-muted-foreground">Loading API docs...</div>
            </div>
        ),
    }
);

export default function ApiDocs() {
    return (
        <>
            <div className="bg-background border-b border-border">
                <div className="max-w-3xl mx-auto px-6 py-12">
                    <h1 className="text-3xl font-bold font-heading mb-3">
                        Build with {APP_CONFIG.NAME}
                    </h1>
                    <p className="text-muted-foreground text-lg leading-relaxed mb-6">
                        Add audio interaction to any website, app, or platform.
                        Vox Pop is open core &mdash; the recording and messaging
                        infrastructure is open source, with AI and team features
                        available as hosted add-ons.
                    </p>
                    <div className="flex flex-wrap gap-x-8 gap-y-3 text-sm">
                        <QuickLink title="Embed Widget" href="#widget">
                            Two lines of code to add audio replies to any page.
                        </QuickLink>
                        <QuickLink title="oEmbed" href="/api/oembed">
                            Auto-embed on WordPress, Slack, Discord, and more.
                        </QuickLink>
                        <QuickLink title="RSS Feeds" href="#rss">
                            Subscribe to prompts as a standard RSS feed.
                        </QuickLink>
                        <QuickLink title="REST API" href="#api">
                            Full CRUD for prompts, replies, users, and uploads.
                        </QuickLink>
                    </div>
                </div>
            </div>
            <ApiDocsClient />
        </>
    );
}

function QuickLink({ title, href, children }: { title: string; href: string; children: React.ReactNode }) {
    return (
        <a href={href} className="group flex-1 min-w-[200px] p-3 -m-3 rounded-lg hover:bg-muted/50 transition-colors">
            <span className="font-medium text-foreground group-hover:text-primary transition-colors">{title}</span>
            <span className="block text-xs text-muted-foreground mt-0.5">{children}</span>
        </a>
    );
}
