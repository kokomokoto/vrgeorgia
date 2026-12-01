'use client';

import React from 'react';
import { createPortal } from 'react-dom';

/** Viewport-fixed admin edit — portaled so SiteChrome overflow-x-clip cannot trap it. */
export function ServicesFloatingEditButton({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => {
    setMounted(true);
  }, []);

  if (!mounted) return null;

  return createPortal(
    <button
      type="button"
      onClick={onClick}
      className="fixed bottom-5 right-5 z-[60] rounded-full bg-blue-600 px-5 py-3 text-sm font-semibold text-white shadow-lg shadow-blue-600/30 transition hover:bg-blue-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 md:bottom-8 md:right-8"
    >
      {label}
    </button>,
    document.body
  );
}