'use client';

import { useEffect, useState } from 'react';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Input } from '@vox-pop/ui/components/ui/input';
import { Label } from '@vox-pop/ui/components/ui/label';
import { Badge } from '@vox-pop/ui/components/ui/badge';
import { toast } from 'sonner';
import { ApiError } from '@vox-pop/bff-client/client';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import type { OrgGroupConnection, OrgGroupSessionStatus } from '@vox-pop/shared/types/records';
import { AlertTriangle, CheckCircle2, Globe, Link2, RefreshCw, Unlink } from 'lucide-react';

interface OrgGroupStatusResponse {
    connection: OrgGroupConnection | null;
    oauthConfigured: boolean;
    linkingEnabled: boolean;
    confidential: boolean;
    defaultGroupHostUrl: string | null;
}

interface StartOAuthResponse {
    authorizeUrl: string;
}

interface OrgAtmosphereGroupCardProps {
    orgId: string;
    orgName: string;
    isAdmin: boolean;
    isOwner: boolean;
    /** Told whether the org has a linked group, on load and when that changes. */
    onLinkedChange?: (linked: boolean) => void;
}

const GROUP_ERROR_MESSAGES: Record<string, string> = {
    expired_start_token: 'The group authorization link expired before starting. Please try again.',
    oauth_not_configured: 'Atmosphere Group OAuth is not configured on this server.',
    group_mismatch: 'You authorized a different Atmosphere Group than the one linked to this organization.',
    group_already_linked: 'That Atmosphere Group is already linked to another Vox Pop organization.',
    sign_up_unavailable: 'The selected group host does not support creating new groups via OAuth.',
    linking_disabled: 'Linking Atmosphere Groups is turned off for now.',
    host_not_allowed: "That account isn't on a group host Vox Pop works with.",
    scope_not_granted: 'The group host did not grant everything Vox Pop needs. Approve as an admin of the group.',
    session_unavailable: 'Vox Pop could not check the group session. Please try again.',
    invalid_context: 'The group authorization session was invalid. Please try again.',
};

function statusBadge(status: OrgGroupSessionStatus) {
    switch (status) {
        case 'active':
            return (
                <Badge variant="secondary" className="gap-1 text-success">
                    <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                    Active
                </Badge>
            );
        case 'needs_reauth':
            return (
                <Badge variant="outline" className="gap-1 border-warning/60 text-warning">
                    <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                    Needs re-authorization
                </Badge>
            );
        case 'revoked':
            return (
                <Badge variant="destructive" className="gap-1">
                    <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                    Disconnected / Revoked
                </Badge>
            );
    }
}

export function OrgAtmosphereGroupCard({ orgId, orgName, isAdmin, isOwner, onLinkedChange }: OrgAtmosphereGroupCardProps) {
    const api = useAuthenticatedApi();
    const [status, setStatus] = useState<OrgGroupStatusResponse | null>(null);
    const [loading, setLoading] = useState(true);
    const [groupIdentifier, setGroupIdentifier] = useState('');
    const [starting, setStarting] = useState<'create' | 'link' | 'reauthorize' | null>(null);
    const [verifying, setVerifying] = useState(false);
    const [disconnecting, setDisconnecting] = useState(false);
    const [confirmDisconnect, setConfirmDisconnect] = useState(false);
    /** What disconnecting now would strand, once the server has said so. */
    const [pendingWarning, setPendingWarning] = useState<string | null>(null);

    const linked = status?.connection != null;
    useEffect(() => {
        onLinkedChange?.(linked);
    }, [linked, onLinkedChange]);

    useEffect(() => {
        if (typeof window === 'undefined') return;
        const params = new URLSearchParams(window.location.search);
        const connected = params.get('group');
        const groupError = params.get('group_error');
        if (connected === 'connected') {
            toast.success('Atmosphere Group connected');
            params.delete('group');
            const next = params.toString();
            window.history.replaceState({}, '', `${window.location.pathname}${next ? `?${next}` : ''}`);
        } else if (groupError) {
            toast.error(GROUP_ERROR_MESSAGES[groupError] ?? `Could not connect Atmosphere Group (${groupError})`);
            params.delete('group_error');
            const next = params.toString();
            window.history.replaceState({}, '', `${window.location.pathname}${next ? `?${next}` : ''}`);
        }
    }, []);

    useEffect(() => {
        let cancelled = false;
        void (async () => {
            try {
                const data = await api.getData<OrgGroupStatusResponse>(
                    `/organizations/${encodeURIComponent(orgId)}/group`,
                );
                if (!cancelled) {
                    setStatus(data);
                }
            } catch (err) {
                if (!cancelled) {
                    toast.error(err instanceof Error ? err.message : 'Could not load Atmosphere Group status');
                }
            } finally {
                if (!cancelled) {
                    setLoading(false);
                }
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [api, orgId]);

    const startOAuth = async (
        payload:
            | { mode: 'create' }
            | { mode: 'link'; groupIdentifier: string }
            | { mode: 'reauthorize' },
    ) => {
        setStarting(payload.mode);
        try {
            const res = await api.postData<StartOAuthResponse>(
                `/organizations/${encodeURIComponent(orgId)}/group/oauth/start`,
                payload,
            );
            window.location.assign(res.authorizeUrl);
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not start group authorization');
            setStarting(null);
        }
    };

    const handleLinkSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        const cleaned = groupIdentifier.trim();
        if (!cleaned) return;
        void startOAuth({ mode: 'link', groupIdentifier: cleaned });
    };

    const handleVerify = async () => {
        setVerifying(true);
        try {
            const updated = await api.postData<OrgGroupConnection>(
                `/organizations/${encodeURIComponent(orgId)}/group/verify`,
                {},
            );
            setStatus((prev) => (prev ? { ...prev, connection: updated } : prev));
            if (updated.sessionStatus === 'active') {
                toast.success('Atmosphere Group session verified');
            } else {
                toast.error(updated.sessionError ?? 'Atmosphere Group session needs re-authorization');
            }
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not verify group session');
        } finally {
            setVerifying(false);
        }
    };

    const closeDisconnect = () => {
        setConfirmDisconnect(false);
        setPendingWarning(null);
    };

    const handleDisconnect = async () => {
        setDisconnecting(true);
        try {
            await api.deleteData(
                `/organizations/${encodeURIComponent(orgId)}/group${pendingWarning ? '?force=true' : ''}`,
            );
            setStatus((prev) => (prev ? { ...prev, connection: null } : prev));
            closeDisconnect();
            toast.success('Atmosphere Group disconnected');
        } catch (err) {
            if (err instanceof ApiError && err.code === 'writes_pending') {
                setPendingWarning(err.message);
                return;
            }
            toast.error(err instanceof Error ? err.message : 'Could not disconnect Atmosphere Group');
        } finally {
            setDisconnecting(false);
        }
    };

    const conn = status?.connection ?? null;

    // Linking is off by default (`ATPROTO_GROUP_LINKING` on the BFF): show the
    // section only to an org that already has a group to manage.
    if (loading || (!conn && !status?.linkingEnabled)) return null;

    return (
        <>
            <section className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                    <div>
                        <h2 className="text-base font-medium text-foreground">Atmosphere Group (AT Protocol)</h2>
                        <p className="text-xs text-muted-foreground">
                            Back {orgName} with a portable Atmosphere Group DID (`org.atgrp`) so your team&apos;s identity
                            and spaces work across AT Protocol apps.
                        </p>
                    </div>
                    {conn && statusBadge(conn.sessionStatus)}
                </div>

                {conn ? (
                    <div className="space-y-4 rounded-lg border border-border p-4">
                        {conn.sessionStatus !== 'active' && (
                            <div className="flex items-start gap-2.5 rounded-md border border-warning/40 bg-warning/10 p-3 text-xs text-warning">
                                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                                <div className="space-y-1">
                                    <p className="font-medium">Group session requires re-authorization</p>
                                    <p>
                                        {conn.sessionError ??
                                            'The admin who authorized this group may have changed roles or left. An org admin should re-authorize Vox Pop.'}
                                    </p>
                                </div>
                            </div>
                        )}

                        <dl className="grid gap-2 text-sm sm:grid-cols-2">
                            <div>
                                <dt className="text-xs text-muted-foreground">Group DID</dt>
                                <dd className="break-all font-mono text-xs text-foreground">{conn.groupDid}</dd>
                            </div>
                            {conn.groupHandle && (
                                <div>
                                    <dt className="text-xs text-muted-foreground">Group handle</dt>
                                    <dd className="text-xs text-foreground">@{conn.groupHandle}</dd>
                                </div>
                            )}
                            <div>
                                <dt className="text-xs text-muted-foreground">Group host</dt>
                                <dd className="break-all text-xs text-foreground">{conn.groupHostUrl}</dd>
                            </div>
                            <div>
                                <dt className="text-xs text-muted-foreground">Protocol dialect</dt>
                                <dd className="font-mono text-xs text-foreground">{conn.dialect}</dd>
                            </div>
                        </dl>

                        {isAdmin && (
                            <div className="flex flex-wrap items-center gap-2 pt-1">
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    isLoading={verifying}
                                    onClick={() => void handleVerify()}
                                >
                                    <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                                    Verify session
                                </Button>
                                <Button
                                    type="button"
                                    variant={conn.sessionStatus === 'active' ? 'outline' : 'default'}
                                    size="sm"
                                    isLoading={starting === 'reauthorize'}
                                    disabled={!status?.oauthConfigured}
                                    onClick={() => void startOAuth({ mode: 'reauthorize' })}
                                >
                                    <Link2 className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                                    Re-authorize
                                </Button>

                                {isOwner && !confirmDisconnect && (
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        className="text-destructive hover:text-destructive"
                                        onClick={() => setConfirmDisconnect(true)}
                                    >
                                        <Unlink className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                                        Disconnect
                                    </Button>
                                )}
                            </div>
                        )}

                        {isOwner && confirmDisconnect && (
                            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/5 p-3">
                                <p className="text-xs text-muted-foreground">
                                    Unlink this Atmosphere Group from {orgName}? The group itself stays intact on{' '}
                                    <span className="font-mono">{conn.groupHostUrl}</span>, with its prompts and
                                    replies, and Vox Pop can no longer delete them there.
                                    {pendingWarning && (
                                        <span role="alert" className="mt-2 block font-medium text-destructive">
                                            {pendingWarning}
                                        </span>
                                    )}
                                </p>
                                <div className="flex items-center gap-2">
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        onClick={closeDisconnect}
                                    >
                                        Cancel
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="destructive"
                                        size="sm"
                                        isLoading={disconnecting}
                                        onClick={() => void handleDisconnect()}
                                    >
                                        {pendingWarning ? 'Disconnect anyway' : 'Confirm disconnect'}
                                    </Button>
                                </div>
                            </div>
                        )}
                    </div>
                ) : !isAdmin ? (
                    <p className="text-sm text-muted-foreground">
                        Not connected to an Atmosphere Group yet. An org admin can create or link one.
                    </p>
                ) : (
                    <div className="space-y-4 rounded-lg border border-border p-4">
                        {status?.defaultGroupHostUrl && (
                            <div className="flex flex-wrap items-center justify-between gap-3">
                                <div>
                                    <p className="text-sm font-medium text-foreground">Create a new Atmosphere Group</p>
                                    <p className="text-xs text-muted-foreground">
                                        Start a new group on <span className="font-mono">{status.defaultGroupHostUrl}</span>{' '}
                                        and authorize Vox Pop in one step.
                                    </p>
                                </div>
                                <Button
                                    type="button"
                                    size="sm"
                                    isLoading={starting === 'create'}
                                    onClick={() => void startOAuth({ mode: 'create' })}
                                >
                                    <Globe className="mr-1.5 h-4 w-4" aria-hidden="true" />
                                    Create group
                                </Button>
                            </div>
                        )}

                        {status?.defaultGroupHostUrl && <hr className="border-border" />}

                        <form onSubmit={handleLinkSubmit} className="space-y-2">
                            <Label htmlFor="org-group-identifier">Link an existing Atmosphere Group</Label>
                            <div className="flex flex-col gap-2 sm:flex-row">
                                <Input
                                    id="org-group-identifier"
                                    value={groupIdentifier}
                                    onChange={(e) => setGroupIdentifier(e.target.value)}
                                    placeholder="acme.groups.example or did:plc:..."
                                    className="flex-1"
                                />
                                <Button type="submit" variant="outline" isLoading={starting === 'link'}>
                                    <Link2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
                                    Link group
                                </Button>
                            </div>
                        </form>
                    </div>
                )}
            </section>
            <hr className="border-border" />
        </>
    );
}
