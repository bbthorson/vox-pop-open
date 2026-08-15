import { useState } from 'react';
import { Check, Sparkles, Clock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from '@/components/ui/card';
import { getIndividualPlans, getOrgPlans, getPlan, type Plan } from '@/content/plans';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';

type BillingCycle = 'monthly' | 'annual';

function PlanCard({ plan, cycle }: { plan: Plan; cycle: BillingCycle }) {
    const isFreeTier = plan.id === 'free';
    const isCreatorPro = plan.id === 'creator_pro';
    
    let priceDisplay = plan.price;
    if (plan.monthlyPrice && plan.annualPrice) {
        priceDisplay = cycle === 'annual' ? plan.annualPrice : plan.monthlyPrice;
    }

    return (
        <Card className={`border-2 relative overflow-hidden transition-all duration-200 ${
            isCreatorPro 
                ? 'border-primary shadow-lg shadow-primary/10 bg-gradient-to-b from-primary/5 via-background to-background' 
                : isFreeTier 
                    ? 'border-muted-foreground/30' 
                    : 'border-border'
        }`}>
            {plan.badge && (
                <div className={`absolute top-0 right-0 px-3 py-1 text-xs font-bold uppercase tracking-wider rounded-bl-lg ${
                    isCreatorPro 
                        ? 'bg-primary text-primary-foreground' 
                        : 'bg-muted text-muted-foreground'
                }`}>
                    {plan.badge}
                </div>
            )}
            <CardHeader className="pt-6">
                <div className="flex items-center gap-2 mb-1">
                    {isCreatorPro && <Sparkles className="h-5 w-5 text-primary" />}
                    <CardTitle className="text-2xl font-bold font-heading">{plan.name}</CardTitle>
                </div>
                <CardDescription className="min-h-[2.5rem]">
                    {plan.comingSoon ? (
                        <span className="text-muted-foreground font-semibold">Coming Soon</span>
                    ) : priceDisplay ? (
                        // inline-flex span, not a div: CardDescription renders a <p>, and a
                        // <div> inside it is invalid HTML the browser reparents, breaking hydration.
                        <span className="inline-flex items-baseline gap-1">
                            <span className="text-4xl font-extrabold text-foreground">{priceDisplay}</span>
                            {plan.period && (
                                <span className="text-muted-foreground text-sm font-medium">
                                    /{plan.period}{cycle === 'annual' && plan.annualPrice ? ' (billed annually)' : ''}
                                </span>
                            )}
                        </span>
                    ) : (
                        <span className="text-muted-foreground font-semibold">Custom Pricing</span>
                    )}
                </CardDescription>
                <p className="text-sm text-muted-foreground mt-2 leading-relaxed">{plan.tagline}</p>
            </CardHeader>
            <CardContent>
                {!isFreeTier && (
                    <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-4">
                        Everything in Free, plus:
                    </p>
                )}
                <ul className="space-y-3">
                    {plan.features
                        .filter(f => isFreeTier ? (f.included || f.comingSoon) : !getPlan('free').features.some(ff => ff.label === f.label && ff.included))
                        .map(feature => (
                            <li key={feature.label} className="flex items-start gap-2.5">
                                {feature.comingSoon ? (
                                    <Clock className="h-4 w-4 text-muted-foreground flex-shrink-0 mt-0.5" />
                                ) : (
                                    <Check className={`h-4 w-4 flex-shrink-0 mt-0.5 ${isCreatorPro ? 'text-primary font-bold' : 'text-foreground'}`} />
                                )}
                                <span className={`text-sm ${feature.comingSoon ? 'text-muted-foreground italic' : 'text-foreground'}`}>
                                    {feature.label}
                                    {feature.comingSoon && ' (coming soon)'}
                                </span>
                            </li>
                        ))}
                </ul>
            </CardContent>
            <CardFooter className="pt-4 pb-6">
                {plan.ctaHref ? (
                    <Button asChild className="w-full font-semibold" size="lg" variant={isCreatorPro ? 'default' : isFreeTier ? 'outline' : 'secondary'}>
                        <a href={plan.ctaHref}>{plan.cta}</a>
                    </Button>
                ) : plan.cta === 'Contact Sales' ? (
                    <Button asChild className="w-full font-semibold" size="lg" variant="outline">
                        <a href={`mailto:${APP_CONFIG.SALES_EMAIL}`}>{plan.cta}</a>
                    </Button>
                ) : (
                    <Button className="w-full font-semibold" size="lg" variant="outline" disabled>
                        {plan.cta}
                    </Button>
                )}
            </CardFooter>
        </Card>
    );
}

export default function PricingPreview() {
    const [cycle, setCycle] = useState<BillingCycle>('annual');
    const individualPlans = getIndividualPlans();
    const orgPlans = getOrgPlans();

    return (
        <div className="space-y-12">
            {/* Billing Cycle Toggle */}
            <div className="flex items-center justify-center gap-3">
                <span className={`text-sm font-medium ${cycle === 'monthly' ? 'text-foreground font-semibold' : 'text-muted-foreground'}`}>
                    Monthly billing
                </span>
                <button
                    type="button"
                    role="switch"
                    aria-checked={cycle === 'annual'}
                    onClick={() => setCycle(cycle === 'monthly' ? 'annual' : 'monthly')}
                    className="relative inline-flex h-7 w-12 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2 bg-primary"
                >
                    <span
                        className={`pointer-events-none inline-block h-6 w-6 transform rounded-full bg-background shadow ring-0 transition duration-200 ease-in-out ${
                            cycle === 'annual' ? 'translate-x-5' : 'translate-x-0'
                        }`}
                    />
                </button>
                <div className="flex items-center gap-1.5">
                    <span className={`text-sm font-medium ${cycle === 'annual' ? 'text-foreground font-semibold' : 'text-muted-foreground'}`}>
                        Annual billing
                    </span>
                    <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-semibold bg-success/10 text-success border border-success/20">
                        Save 20%
                    </span>
                </div>
            </div>

            <div>
                <h3 className="text-xl font-bold text-center mb-6 font-heading">For Independent Creators</h3>
                <div className="grid md:grid-cols-2 gap-8 max-w-4xl mx-auto">
                    {individualPlans.map(plan => (
                        <PlanCard key={plan.id} plan={plan} cycle={cycle} />
                    ))}
                </div>
            </div>

            <div>
                <h3 className="text-xl font-bold text-center mb-6 font-heading">For Teams, Networks & Enterprises</h3>
                <div className="grid md:grid-cols-2 gap-8 max-w-4xl mx-auto">
                    {orgPlans.map(plan => (
                        <PlanCard key={plan.id} plan={plan} cycle={cycle} />
                    ))}
                </div>
            </div>
        </div>
    );
}
