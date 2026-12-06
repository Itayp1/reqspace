import { useEffect, useRef, useState } from 'react';

const fade = (left: boolean, right: boolean) =>
  `linear-gradient(to right, ${left ? 'transparent, black 3rem' : 'black, black'}, black ${right ? 'calc(100% - 3rem), transparent' : '100%, black'})`;

/**
 * Scroll cue for a horizontally scrolling tab strip (UX-220/UX-309): each edge that cuts off hidden
 * content fades out. Spread the result on the strip: <div {...fade} className="overflow-x-auto ...">.
 */
export function useScrollFade() {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const check = () => {
    const el = ref.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setEdges(e => (e.left === left && e.right === right ? e : { left, right }));
  };
  useEffect(check); // re-measure after every render (cheap: a no-op when unchanged)
  useEffect(() => {
    window.addEventListener('resize', check);
    return () => window.removeEventListener('resize', check);
  }, []);
  const mask = edges.left || edges.right ? fade(edges.left, edges.right) : undefined;
  return { ref, onScroll: check, style: mask ? { maskImage: mask, WebkitMaskImage: mask } : undefined };
}
