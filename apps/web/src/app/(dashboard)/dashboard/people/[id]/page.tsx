import React from 'react';
import { notFound } from 'next/navigation';
import { getAdminAuth, isUsingEmulator } from '@/lib/firebase/admin';
import { serverProxy } from '@/lib/api/server-proxy';
import ReplierDetail from '@/components/features/user/ReplierDetail';
import { Button } from '@/components/ui/button';
import { ArrowLeft, MessageSquare, Phone, Mic } from 'lucide-react';
import Link from 'next/link';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

interface ListenerPageProps {
    params: Promise<{
        id: string;
    }>;
}

export default async function ListenerPage({ params }: ListenerPageProps) {
    const { id } = await params;
    const sessionCookie = (await cookies()).get('__session')?.value;
    if (!sessionCookie) redirect('/login');

    let currentUserId: string;
    try {
        const decodedToken = await getAdminAuth().verifySessionCookie(sessionCookie, !isUsingEmulator());
        currentUserId = decodedToken.uid;
    } catch {
        redirect('/login');
    }

    const profileData = await serverProxy.feeds.getUserProfileDataByUid(currentUserId);
    if (!profileData) return notFound();

    const { allPromptsWithReplies, repliers } = profileData;

    const listener = repliers.find(r => r.handle === id);

    if (!listener) {
        return (
            <div className="p-8">
                <Link href="/dashboard" className="flex items-center text-muted-foreground hover:text-foreground mb-8">
                    <ArrowLeft className="mr-2 h-4 w-4" /> Back to Dashboard
                </Link>
                <div className="text-center">
                    <h2 className="text-2xl font-bold">Listener Not Found</h2>
                    <p className="text-muted-foreground">This listener could not be found in your audience.</p>
                </div>
            </div>
        );
    }

    return (
        <div className="min-h-screen bg-background p-8">
            <div className="max-w-4xl mx-auto space-y-8">
                {/* Header */}
                <div className="flex items-center justify-between">
                    <Link href="/dashboard" className="flex items-center text-muted-foreground hover:text-foreground transition-colors">
                        <ArrowLeft className="mr-2 h-4 w-4" /> Back to Dashboard
                    </Link>
                </div>

                <Card>
                    <CardHeader>
                        <CardTitle className="text-4xl font-heading font-bold text-foreground mb-2">{listener.handle}</CardTitle>
                        <p className="text-muted-foreground flex items-center gap-2">
                            <MessageSquare className="h-4 w-4" /> {listener.totalReplies} lifetime replies
                        </p>
                    </CardHeader>
                    <CardContent className="grid gap-8 md:grid-cols-[1fr_3fr]">
                        {/* Sidebar */}
                        <div className="space-y-6">
                            <div className="bg-card border border-border rounded-xl p-6 shadow-sm">
                                <h3 className="font-semibold text-lg mb-4">Quick Actions</h3>
                                <div className="space-y-3">
                                    <Button className="w-full justify-start" variant="outline">
                                        <Phone className="mr-2 h-4 w-4" /> Reply via SMS
                                    </Button>
                                    <Button className="w-full justify-start" variant="outline">
                                        <Mic className="mr-2 h-4 w-4" /> Reply via Voice
                                    </Button>
                                </div>
                                <p className="text-xs text-muted-foreground mt-4">
                                    * Telephony features are currently in beta.
                                </p>
                            </div>

                            <div className="bg-card border border-border rounded-xl p-6 shadow-sm">
                                <h3 className="font-semibold text-lg mb-4">Listener Details</h3>
                                <div className="space-y-4 text-sm">
                                    <div>
                                        <span className="text-muted-foreground block">Last Active</span>
                                        <span className="font-medium">
                                            {listener.lastReplyDate ? new Date(listener.lastReplyDate).toLocaleDateString() : 'Unknown'}
                                        </span>
                                    </div>
                                    <div>
                                        <span className="text-muted-foreground block">Verification</span>
                                        <span className="inline-flex items-center px-2 py-1 rounded-full text-xs font-medium bg-success/10 text-success dark:bg-success/30 dark:text-success">
                                            Verified
                                        </span>
                                    </div>
                                </div>
                            </div>
                        </div>
                        {/* Main Content */}
                        <div className="space-y-8">
                            <ReplierDetail replier={listener} allPrompts={allPromptsWithReplies} />
                        </div>
                    </CardContent>
                </Card>
            </div>
        </div>
    );
}
