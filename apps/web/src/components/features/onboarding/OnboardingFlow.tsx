
'use client';

import React from 'react';
import { useOnboarding } from '@/hooks/use-onboarding';
import { Card, CardContent } from "@vox-pop/ui/components/ui/card";
import { Input } from "@vox-pop/ui/components/ui/input";
import { Button } from "@vox-pop/ui/components/ui/button";
import { Label } from "@vox-pop/ui/components/ui/label";
import { Loader2, ArrowRight } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import FocusCard from '@/components/layout/FocusCard';
import { StepProgressBar } from '@vox-pop/ui/components/ui/step-progress-bar';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';

export default function OnboardingFlow() {
    const {
        step,
        setStep,
        handle,
        setHandle,
        isSubmitting,
        handleIdentitySubmit,
        handleProfileSubmit,
        displayName,
        setDisplayName,
        bio,
        setBio,
    } = useOnboarding();

    const getHeaderProps = () => {
        switch (step) {
            case 'identity':
                return { title: "Claim your handle", description: "This will be your unique URL." };
            case 'profile':
                return { title: "Complete your profile", description: "Tell us a bit about yourself." };
            default:
                return {};
        }
    };

    const { title, description } = getHeaderProps();

    const progressValue = React.useMemo(() => {
        switch (step) {
            case 'identity': return 50;
            case 'profile': return 100;
            default: return 50;
        }
    }, [step]);

    return (
        <FocusCard
            title={title}
            description={description}
        >
            <Card className="shadow-xl bg-background/80 backdrop-blur-xl border-border/50 overflow-hidden relative">
                <StepProgressBar value={progressValue} aria-label="Onboarding progress" />

                <CardContent className="pt-8 min-h-[300px] flex flex-col justify-center">
                    <AnimatePresence mode="wait">

                        {/* STEP 1: IDENTITY */}
                        {step === 'identity' && (
                            <motion.form
                                key="identity"
                                initial={{ opacity: 0, x: 20 }}
                                animate={{ opacity: 1, x: 0 }}
                                exit={{ opacity: 0, x: -20 }}
                                onSubmit={handleIdentitySubmit}
                                className="space-y-6"
                            >
                                <div className="space-y-2">
                                    <div className="relative">
                                        <span className="absolute left-4 top-1/2 -translate-y-1/2 text-muted-foreground font-medium text-lg">@</span>
                                        <Input
                                            placeholder="username"
                                            className="pl-9"
                                            size="focus"
                                            value={handle}
                                            onChange={(e) => setHandle(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                                            autoFocus
                                            aria-label="Username"
                                        />
                                    </div>
                                    <p className="text-sm text-muted-foreground text-center">
                                        {APP_CONFIG.PUBLIC_HOST}/@<strong>{handle || 'username'}</strong>
                                    </p>
                                </div>
                                <Button type="submit" className="w-full" size="xl" disabled={!handle || isSubmitting}>
                                    {isSubmitting ? <Loader2 className="animate-spin" /> : <>Next <ArrowRight className="ml-2 h-5 w-5" /></>}
                                </Button>
                            </motion.form>
                        )}

                        {/* STEP 2: PROFILE */}
                        {step === 'profile' && (
                            <motion.form
                                key="profile"
                                initial={{ opacity: 0, x: 20 }}
                                animate={{ opacity: 1, x: 0 }}
                                exit={{ opacity: 0, x: -20 }}
                                onSubmit={handleProfileSubmit}
                                className="space-y-6"
                            >
                                <div className="space-y-4">
                                    <div className="space-y-2">
                                        <Label htmlFor="display-name">Display Name</Label>
                                        <Input
                                            id="display-name"
                                            placeholder="e.g. Brad Thorson"
                                            value={displayName}
                                            onChange={(e) => setDisplayName(e.target.value)}
                                            size="focus"
                                            autoFocus
                                        />
                                    </div>
                                    <div className="space-y-2">
                                        <Label htmlFor="bio">Bio (Optional)</Label>
                                        <Input
                                            id="bio"
                                            placeholder="Podcaster, Creator, Human..."
                                            value={bio}
                                            onChange={(e) => setBio(e.target.value)}
                                        />
                                    </div>
                                </div>
                                <Button type="submit" className="w-full" size="xl" disabled={!displayName || isSubmitting}>
                                    {isSubmitting ? <Loader2 className="animate-spin" /> : <>Complete Setup <ArrowRight className="ml-2 h-5 w-5" /></>}
                                </Button>
                                <Button variant="ghost" onClick={() => setStep('identity')} className="w-full">
                                    Back
                                </Button>
                            </motion.form>
                        )}

                    </AnimatePresence>
                </CardContent>
            </Card>
        </FocusCard>
    );
}
