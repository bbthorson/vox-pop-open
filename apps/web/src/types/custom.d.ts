import 'react';

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'prompt-widget': React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, {
        prompt?: string;
        user?: string;
        collapsedButtonText?: string;
        defaultExpanded?: string;
      }>;
    }
  }
}

declare global {
  interface Window {
    webkitAudioContext: typeof AudioContext;
  }
}
