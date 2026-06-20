import Link from 'next/link';
import { Button } from '@vox-pop/ui/components/ui/button';
import { UserX } from 'lucide-react';

export default function PublicNotFound() {
  return (
    <div className="flex flex-col items-center justify-center min-h-[50vh] text-center px-4">
      <div className="h-16 w-16 rounded-full bg-muted flex items-center justify-center mb-6">
        <UserX className="h-8 w-8 text-muted-foreground" />
      </div>
      <h1 className="text-2xl font-bold mb-2">Profile not found</h1>
      <p className="text-muted-foreground mb-6 max-w-sm">
        This user may have changed their handle or their profile doesn&apos;t exist.
      </p>
      <Button asChild variant="outline">
        <Link href="/">Go Home</Link>
      </Button>
    </div>
  );
}
