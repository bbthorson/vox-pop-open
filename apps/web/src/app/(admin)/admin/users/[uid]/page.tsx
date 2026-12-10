import Link from 'next/link';
import { notFound } from 'next/navigation';
import { serverProxy } from '@vox-pop/bff-client/server-proxy';
import { DisableUserControl } from '@/components/features/admin/DisableUserControl';
import { EraseUserControl } from '@/components/features/admin/EraseUserControl';

/**
 * One account's support view (`specs/admin-dashboard.md` § 6.2).
 *
 * Every section after Identity can come back null — "unavailable" — because the
 * BFF degrades each source on its own. The page says so per section rather than
 * rendering an empty list, which would read as "this creator has no prompts".
 */

export const dynamic = 'force-dynamic';

function when(iso: string | null): string {
    return iso ? new Date(iso).toLocaleString() : '—';
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <section className="space-y-2">
            <h2 className="font-heading text-sm uppercase tracking-wide text-muted-foreground">{title}</h2>
            {children}
        </section>
    );
}

function Unavailable() {
    return (
        <div className="rounded-md border border-dashed border-border px-4 py-3 text-sm text-muted-foreground">
            Unavailable. That source did not answer; this is not the same as empty.
        </div>
    );
}

/** A two-column fact list. */
function Facts({ rows }: { rows: [string, React.ReactNode][] }) {
    return (
        <dl className="grid gap-x-6 gap-y-1.5 rounded-md border border-border bg-card px-4 py-3 text-sm sm:grid-cols-[10rem_1fr]">
            {rows.map(([label, value]) => (
                <div key={label} className="contents">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="min-w-0 break-words">{value}</dd>
                </div>
            ))}
        </dl>
    );
}

export default async function AdminUserDetailPage(props: { params: Promise<{ uid: string }> }) {
    const { uid } = await props.params;
    const detail = await serverProxy.admin.getUser(uid);
    if (!detail) notFound();

    const { identity, orgs, telephony, screeningRuleCount, prompts } = detail;

    return (
        <div className="space-y-8">
            <div>
                <Link href="/admin/users" className="text-sm text-primary hover:underline">
                    ← Users
                </Link>
                <h1 className="mt-2 font-heading text-xl">
                    {identity.handle ? `@${identity.handle}` : identity.uid}
                    {identity.status !== 'active' && (
                        <span className="ml-3 align-middle text-xs uppercase text-destructive">
                            {identity.status}
                        </span>
                    )}
                </h1>
            </div>

            <Section title="Identity">
                <Facts
                    rows={[
                        ['uid', <code key="uid" className="text-xs">{identity.uid}</code>],
                        ['Display name', identity.displayName ?? '—'],
                        ['Phone', identity.maskedPhone ?? '—'],
                        ['Bluesky', identity.blueskyHandle ?? '—'],
                        ['DID', identity.did ? <code key="did" className="text-xs">{identity.did}</code> : '—'],
                        [
                            'Plan',
                            identity.tierSource
                                ? `${identity.tier} (${identity.tierSource}${identity.tierGrantedBy ? `, by ${identity.tierGrantedBy}` : ''}, ${when(identity.tierGrantedAt)})`
                                : identity.tier,
                        ],
                        ['Created', when(identity.createdAt)],
                        ['Last seen', when(identity.lastSeenAt)],
                    ]}
                />
            </Section>

            <Section title="Prompts (from Antiphony, newest 10)">
                {prompts === null ? (
                    <Unavailable />
                ) : prompts.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No prompts.</p>
                ) : (
                    <ul className="divide-y divide-border rounded-md border border-border bg-card">
                        {prompts.map((p) => (
                            <li key={p.postId} className="px-4 py-2.5 text-sm">
                                <div className="flex flex-wrap items-baseline justify-between gap-2">
                                    <Link
                                        href={`/admin/content/${encodeURIComponent(p.postId)}`}
                                        className="font-medium text-primary hover:underline"
                                    >
                                        {p.title || p.text || 'Untitled'}
                                    </Link>
                                    <span className="text-xs text-muted-foreground">{when(p.createdAt)}</span>
                                </div>
                                <div className="mt-0.5 text-xs text-muted-foreground">
                                    <code>{p.postId}</code>
                                    {p.transcribe && ` · transcription ${p.transcribe}`}
                                </div>
                            </li>
                        ))}
                    </ul>
                )}
            </Section>

            <Section title="Organizations">
                {orgs === null ? (
                    <Unavailable />
                ) : orgs.length === 0 ? (
                    <p className="text-sm text-muted-foreground">Not a member of any organization.</p>
                ) : (
                    <Facts rows={orgs.map((o) => [o.name, `${o.role} · since ${when(o.joinedAt)}`])} />
                )}
            </Section>

            <Section title="Voicemail and telephony">
                {telephony === null ? (
                    <Unavailable />
                ) : (
                    <Facts
                        rows={[
                            [
                                'Connector',
                                telephony.connectorState
                                    ? `${telephony.connectorState}${telephony.enabled ? '' : ' (disabled)'}${telephony.connectorDetail ? `: ${telephony.connectorDetail}` : ''}`
                                    : 'Never configured',
                            ],
                            ['SIP credentials', telephony.hasSip ? 'Provisioned' : 'None'],
                            ['Default prompt', telephony.defaultPromptId ?? 'Newest prompt'],
                            ['Extensions', String(telephony.extensionCount)],
                        ]}
                    />
                )}
            </Section>

            <Section title="Access">
                {identity.status === 'deactivated' ? (
                    <p className="text-sm text-muted-foreground">
                        Deactivated by its owner. There is nothing to disable.
                    </p>
                ) : (
                    <DisableUserControl uid={identity.uid} status={identity.status} />
                )}
            </Section>

            <Section title="Screening">
                {screeningRuleCount === null ? (
                    <Unavailable />
                ) : (
                    <p className="text-sm">
                        {screeningRuleCount} {screeningRuleCount === 1 ? 'rule' : 'rules'}
                        <span className="ml-2 text-xs text-muted-foreground">
                            (counted, not shown: a blocklist is sensitive)
                        </span>
                    </p>
                )}
            </Section>

            <Section title="Erase">
                <EraseUserControl uid={identity.uid} handle={identity.handle} />
            </Section>
        </div>
    );
}
