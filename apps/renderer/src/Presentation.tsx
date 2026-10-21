import React from 'react';
import type { ReactNode } from 'react';
import { MotionConfig } from 'motion/react';
import { Toaster } from 'sonner';
import { CircleCheck, CircleX, Info, LoaderCircle, TriangleAlert, X } from 'lucide-react';

/** One window lifetime, independent of which existing panel is visible. */
export function Presentation({ children }: { children: ReactNode }) {
  return <MotionConfig reducedMotion="user">
    {children}
    <Toaster theme="dark" className="wivyn-toaster" closeButton
      icons={{ success: <CircleCheck aria-hidden="true" size={16} />, error: <CircleX aria-hidden="true" size={16} />,
        info: <Info aria-hidden="true" size={16} />, warning: <TriangleAlert aria-hidden="true" size={16} />,
        loading: <LoaderCircle aria-hidden="true" size={16} />, close: <X aria-hidden="true" size={12} /> }}
      toastOptions={{ classNames: { toast: 'wivyn-toast', closeButton: 'wivyn-toast-close' } }} />
  </MotionConfig>;
}
