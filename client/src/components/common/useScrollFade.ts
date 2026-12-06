import { useEffect, useRef, useState } from 'react';

const FADE = 'linear-gradient(to right, black calc(100% - 3rem), transparent)';

/**
 * Scroll cue for a horizontally scrolling tab strip (UX-220): while more content is hidden on
 * the right, the cut edge fades out. Spread the result on the strip: <div {...fade} className="overflow-x-auto ...">.
 */
export function useScrollFade() {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const check = () => {
    const el = ref.current;
    if (el) setMore(el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
  };
  useEffect(check); // re-measure after every render (cheap: a no-op when unchanged)
  useEffect(() => {
    window.addEventListener('resize', check);
    return () => window.removeEventListener('resize', check);
  }, []);
  return { ref, onScroll: check, style: more ? { maskImage: FADE, WebkitMaskImage: FADE } : undefined };
}
