import { MotionConfig } from 'motion/react';
import type { ReactNode } from 'react';
import { Toaster } from 'sonner';

/** App-wide providers. Motion honours the system's reduced-motion setting everywhere. */
export function Providers({ children }: { children: ReactNode }) {
  return (
    <MotionConfig reducedMotion="user">
      {children}
      <Toaster theme="light" position="bottom-right" />
    </MotionConfig>
  );
}
