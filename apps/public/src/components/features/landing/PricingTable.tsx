import { Check, Minus, Sparkles } from 'lucide-react';

interface FeatureRow {
    name: string;
    description?: string;
    free: boolean | string;
    creatorPro: boolean | string;
    business: boolean | string;
    enterprise: boolean | string;
}

interface FeatureCategory {
    category: string;
    features: FeatureRow[];
}

const MATRIX: FeatureCategory[] = [
    {
        category: 'Capture & Prompts',
        features: [
            {
                name: 'Web Prompts',
                description: 'Create Q&A prompts for your podcast, blog, or social channels',
                free: 'Unlimited',
                creatorPro: 'Unlimited',
                business: 'Unlimited',
                enterprise: 'Unlimited',
            },
            {
                name: 'Web Audio Replies',
                description: 'Capture high-quality audio notes from your audience',
                free: 'Unlimited',
                creatorPro: 'Unlimited',
                business: 'Unlimited',
                enterprise: 'Unlimited',
            },
            {
                name: 'Embeddable Website Widget',
                description: 'Embed the recording widget on any site with two lines of code',
                free: true,
                creatorPro: true,
                business: true,
                enterprise: true,
            },
            {
                name: 'SMS OTP Verification',
                description: 'Verify listener phone numbers via SMS OTP code on capture',
                free: true,
                creatorPro: true,
                business: true,
                enterprise: true,
            },
        ],
    },
    {
        category: 'Audio & AI Curation',
        features: [
            {
                name: 'Speech-to-Text Transcriptions',
                description: 'Automatic speech transcription on all incoming audio replies',
                free: true,
                creatorPro: true,
                business: true,
                enterprise: true,
            },
            {
                name: 'Studio Audio Denoising',
                description: 'Clean up background noise, hum, and room echo via Antiphony pipeline',
                free: false,
                creatorPro: true,
                business: true,
                enterprise: true,
            },
            {
                name: 'AI Response Summaries & Quotes',
                description: 'Summarize 50+ replies in seconds and extract key broadcast quotes',
                free: false,
                creatorPro: true,
                business: true,
                enterprise: true,
            },
            {
                name: 'Searchable Audio Inbox',
                description: 'Search incoming audio notes by spoken transcript keywords',
                free: false,
                creatorPro: true,
                business: true,
                enterprise: true,
            },
        ],
    },
    {
        category: 'Telephony & Messaging',
        features: [
            {
                name: 'Dedicated Phone Hotline',
                description: 'Twilio dial-in phone number for listeners to call or text from any phone line',
                free: false,
                creatorPro: '1 Number (500 mins/mo)',
                business: 'Multiple Lines (2,000 mins/mo)',
                enterprise: 'Carrier / Custom',
            },
            {
                name: 'SMS Reply-Back from Dashboard',
                description: 'Text listeners directly from your inbox ("Featured on Episode 42!")',
                free: false,
                creatorPro: '200 SMS / mo',
                business: '1,000 SMS / mo',
                enterprise: 'Custom Volume',
            },
        ],
    },
    {
        category: 'Branding & Export',
        features: [
            {
                name: 'Custom Widget Branding',
                description: 'Match widget colors to your site and remove Vox Pop branding',
                free: false,
                creatorPro: true,
                business: true,
                enterprise: true,
            },
            {
                name: 'Branded Social Video Generator',
                description: 'Export animated waveform video clips with auto-subtitles for Reels & TikTok',
                free: 'Basic Template',
                creatorPro: 'Custom Branding',
                business: 'Custom Branding',
                enterprise: 'Custom Branding',
            },
            {
                name: 'CSV Contact Export',
                description: 'Export verified listener phone list and notes to CSV',
                free: false,
                creatorPro: true,
                business: true,
                enterprise: true,
            },
        ],
    },
    {
        category: 'Teams, Ad Sync & Infrastructure',
        features: [
            {
                name: 'Meta / Google Ad Retargeting Sync',
                description: 'Sync verified listener contacts directly to custom ad audiences',
                free: false,
                creatorPro: false,
                business: true,
                enterprise: true,
            },
            {
                name: 'Shared Team Inbox & Roles',
                description: 'Collaborate with hosts, producers, and editors in a shared workspace',
                free: false,
                creatorPro: false,
                business: true,
                enterprise: true,
            },
            {
                name: 'Dedicated Tenant Infrastructure',
                description: 'Single-tenant database and storage isolation for high compliance',
                free: false,
                creatorPro: false,
                business: false,
                enterprise: true,
            },
            {
                name: 'Custom Domain & CNAME',
                description: 'Serve capture pages from your own domain (voices.yourbrand.com)',
                free: false,
                creatorPro: false,
                business: false,
                enterprise: true,
            },
        ],
    },
];

function RenderValue({ val }: { val: boolean | string }) {
    if (typeof val === 'boolean') {
        return val ? (
            <Check className="h-5 w-5 text-primary mx-auto" />
        ) : (
            <Minus className="h-4 w-4 text-muted-foreground/40 mx-auto" />
        );
    }
    return <span className="text-sm font-semibold text-foreground">{val}</span>;
}

export default function PricingTable() {
    return (
        <div className="w-full overflow-x-auto mt-16 border rounded-2xl bg-card shadow-sm">
            <table className="w-full text-left border-collapse min-w-[700px]">
                <thead>
                    <tr className="border-b bg-muted/40">
                        <th className="p-4 md:p-6 text-base font-bold text-foreground w-2/5 font-heading">
                            Feature Comparison
                        </th>
                        <th className="p-4 md:p-6 text-center text-sm font-bold text-foreground w-1/5">
                            Free
                        </th>
                        <th className="p-4 md:p-6 text-center text-sm font-bold text-primary w-1/5 bg-primary/5">
                            <span className="inline-flex items-center gap-1">
                                <Sparkles className="h-3.5 w-3.5" />
                                Creator Pro
                            </span>
                            {/* This tier isn't purchasable yet — see `comingSoon` in content/plans.ts. */}
                            <span className="block text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mt-0.5">
                                Coming soon
                            </span>
                        </th>
                        <th className="p-4 md:p-6 text-center text-sm font-bold text-foreground w-1/5">
                            Business & Teams
                        </th>
                    </tr>
                </thead>
                <tbody className="divide-y">
                    {MATRIX.map((section) => (
                        <tr key={section.category + '-group'}>
                            <td colSpan={4} className="p-0">
                                <table className="w-full border-collapse">
                                    <tbody>
                                        <tr className="bg-muted/20">
                                            <td
                                                colSpan={4}
                                                className="px-4 py-3 md:px-6 text-xs font-extrabold uppercase tracking-wider text-muted-foreground"
                                            >
                                                {section.category}
                                            </td>
                                        </tr>
                                        {section.features.map((row) => (
                                            <tr key={row.name} className="hover:bg-muted/10 transition-colors border-t border-border/50">
                                                <td className="p-4 md:px-6 md:py-4 w-2/5">
                                                    <div className="font-semibold text-sm text-foreground">{row.name}</div>
                                                    {row.description && (
                                                        <div className="text-xs text-muted-foreground mt-0.5">{row.description}</div>
                                                    )}
                                                </td>
                                                <td className="p-4 text-center align-middle w-1/5">
                                                    <RenderValue val={row.free} />
                                                </td>
                                                <td className="p-4 text-center align-middle bg-primary/5 w-1/5">
                                                    <RenderValue val={row.creatorPro} />
                                                </td>
                                                <td className="p-4 text-center align-middle w-1/5">
                                                    <RenderValue val={row.business} />
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}
