import { Sparkles } from 'lucide-react';

export default function BetaBadge() {
  return (
    <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-primary/10 text-primary border border-primary/20">
      <Sparkles className="h-3.5 w-3.5" />
      <span>Vox Pop Beta</span>
    </span>
  );
}
