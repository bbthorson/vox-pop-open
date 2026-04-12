import React from 'react';
import Link from 'next/link';
import { Check, Sparkles, Clock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from '@/components/ui/card';
import { getIndividualPlans, getOrgPlans, type Plan } from '@/content/plans';
import { APP_CONFIG } from '@/config/app';

function PlanCard({ plan }: { plan: Plan }) {
    const isFreeTier = plan.id === 'free';

    return (
        <Card className={`border-2 relative overflow-hidden ${isFreeTier ? 'border-primary' : 'border-border'}`}>
            {plan.badge && (
                <div className={`absolute top-0 right-0 px-3 py-1 text-xs font-bold ${isFreeTier ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'}`}>
                    {plan.badge}
                </div>
            )}
            <CardHeader>
                <div className="flex items-center gap-2 mb-1">
                    {!isFreeTier && <Sparkles className="h-5 w-5 text-primary" />}
                    <CardTitle className="text-2xl">{plan.name}</CardTitle>
                </div>
                <CardDescription>
                    {plan.price ? (
                        <>
                            <span className="text-3xl font-bold text-foreground">{plan.price}</span>
                            {plan.period && <span className="text-muted-foreground">/{plan.period}</span>}
                        </>
                    ) : (
                        <span className="text-muted-foreground">Coming Soon</span>
                    )}
                </CardDescription>
                <p className="text-sm text-muted-foreground mt-1">{plan.tagline}</p>
            </CardHeader>
            <CardContent>
                {!isFreeTier && (
                    <p className="text-sm text-muted-foreground mb-4">
                        Everything in Free, plus:
                    </p>
                )}
                <ul className="space-y-3">
                    {plan.features
                        .filter(f => isFreeTier ? (f.included || f.comingSoon) : !getPlan('free').features.some(ff => ff.label === f.label && ff.included))
                        .map(feature => (
                            <li key={feature.label} className="flex items-start gap-2">
                                {feature.comingSoon ? (
                                    <Clock className="h-5 w-5 text-muted-foreground flex-shrink-0 mt-0.5" />
                                ) : (
                                    <Check className={`h-5 w-5 flex-shrink-0 mt-0.5 ${isFreeTier ? 'text-primary' : 'text-muted-foreground'}`} />
                                )}
                                <span className={`text-sm ${isFreeTier ? '' : 'text-muted-foreground'}`}>
                                    {feature.label}
                                </span>
                            </li>
                        ))}
                </ul>
            </CardContent>
            <CardFooter>
                {plan.ctaHref ? (
                    <Button asChild className="w-full" size="lg" variant={isFreeTier ? 'default' : 'outline'}>
                        <Link href={plan.ctaHref}>{plan.cta}</Link>
                    </Button>
                ) : plan.cta === 'Contact Sales' ? (
                    <Button asChild className="w-full" size="lg" variant="outline">
                        <Link href={`mailto:${APP_CONFIG.SALES_EMAIL}`}>{plan.cta}</Link>
                    </Button>
                ) : (
                    <Button className="w-full" size="lg" variant="outline" disabled>
                        {plan.cta}
                    </Button>
                )}
            </CardFooter>
        </Card>
    );
}

// Need getPlan for the "Everything in Free, plus:" filter
import { getPlan } from '@/content/plans';

/**
 * Pricing preview showing all plan tiers.
 * Pulls from the canonical plan definitions in content/plans.ts.
 */
export default function PricingPreview() {
    const individualPlans = getIndividualPlans();
    const orgPlans = getOrgPlans();

    return (
        <div className="space-y-12">
            {/* Individual Plans */}
            <div>
                <h3 className="text-lg font-semibold text-center mb-6">For Creators</h3>
                <div className="grid md:grid-cols-2 gap-8 max-w-4xl mx-auto">
                    {individualPlans.map(plan => (
                        <PlanCard key={plan.id} plan={plan} />
                    ))}
                </div>
            </div>

            {/* Organization Plans */}
            <div>
                <h3 className="text-lg font-semibold text-center mb-6">For Teams & Networks</h3>
                <div className="grid md:grid-cols-2 gap-8 max-w-4xl mx-auto">
                    {orgPlans.map(plan => (
                        <PlanCard key={plan.id} plan={plan} />
                    ))}
                </div>
            </div>
        </div>
    );
}
