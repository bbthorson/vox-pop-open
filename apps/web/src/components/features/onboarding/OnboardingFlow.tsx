
'use client';

import React from 'react';
import { useOnboarding } from '@/hooks/use-onboarding';
import { Card, CardContent } from "@vox-pop/ui/components/ui/card";
import { Input } from "@vox-pop/ui/components/ui/input";
import { Button } from "@vox-pop/ui/components/ui/button";
import { Field } from "@vox-pop/ui/components/ui/field";
import { ArrowRight } from "lucide-react";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import FocusCard from '@/components/layout/FocusCard';
import { StepProgressBar } from '@vox-pop/ui/components/ui/step-progress-bar';
import { HandleInput, useHandleAvailability } from '@/components/features/user/HandleInput';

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
    // No current handle to exclude — a new account is claiming its first one.
    const handleStatus = useHandleAvailability(handle, null);
    const reducedMotion = useReducedMotion() ?? false;

    const getHeaderProps = () => {
        switch (step) {
            case 'identity':
                return { title: "Claim your handle", description: "This will be your unique URL." };
            case 'profile':
                return { title: "Complete your profile", description: "A name and a line about you, shown on your public page." };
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
            <Card className="border-border/60 shadow-sm overflow-hidden relative">
                <StepProgressBar value={progressValue} aria-label="Onboarding progress" />

                <CardContent className="pt-8 min-h-[300px] flex flex-col justify-center">
                    <AnimatePresence mode="wait">

                        {/* STEP 1: IDENTITY */}
                        {step === 'identity' && (
                            <motion.form
                                key="identity"
                                initial={reducedMotion ? false : { opacity: 0, x: 20 }}
                                animate={{ opacity: 1, x: 0 }}
                                exit={reducedMotion ? { opacity: 0 } : { opacity: 0, x: -20 }}
                                onSubmit={handleIdentitySubmit}
                                className="space-y-6"
                            >
                                <HandleInput
                                    id="onboarding-handle"
                                    size="focus"
                                    autoFocus
                                    value={handle}
                                    handle={handle}
                                    status={handleStatus}
                                    onHandleChange={setHandle}
                                    inputProps={{ placeholder: 'username', 'aria-label': 'Handle' }}
                                />
                                <Button
                                    type="submit"
                                    className="w-full"
                                    size="xl"
                                    isLoading={isSubmitting}
                                    disabled={!handle || handleStatus === 'taken'}
                                >
                                    {isSubmitting ? 'Saving…' : <>Next <ArrowRight className="ml-2 h-5 w-5" aria-hidden="true" /></>}
                                </Button>
                            </motion.form>
                        )}

                        {/* STEP 2: PROFILE */}
                        {step === 'profile' && (
                            <motion.form
                                key="profile"
                                initial={reducedMotion ? false : { opacity: 0, x: 20 }}
                                animate={{ opacity: 1, x: 0 }}
                                exit={reducedMotion ? { opacity: 0 } : { opacity: 0, x: -20 }}
                                onSubmit={handleProfileSubmit}
                                className="space-y-6"
                            >
                                <div className="space-y-4">
                                    <Field label="Display name" htmlFor="display-name">
                                        <Input
                                            id="display-name"
                                            placeholder="e.g. Brad Thorson"
                                            value={displayName}
                                            onChange={(e) => setDisplayName(e.target.value)}
                                            size="focus"
                                            autoFocus
                                        />
                                    </Field>
                                    <Field label="Bio" htmlFor="bio" optional>
                                        <Input
                                            id="bio"
                                            placeholder="Host of a weekly show about…"
                                            value={bio}
                                            onChange={(e) => setBio(e.target.value)}
                                        />
                                    </Field>
                                </div>
                                <Button type="submit" className="w-full" size="xl" isLoading={isSubmitting} disabled={!displayName}>
                                    {isSubmitting ? 'Saving…' : <>Complete Setup <ArrowRight className="ml-2 h-5 w-5" aria-hidden="true" /></>}
                                </Button>
                                <Button type="button" variant="ghost" onClick={() => setStep('identity')} className="w-full">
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
