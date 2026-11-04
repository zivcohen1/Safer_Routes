'use client';

// "How it works": closed by default, so the home page is one screen and people can start a trip right away.
// It opens with the button, or with a link to one of its sections (/#how, /#findings ...). Inside, each section
// ends with a "Next" arrow, so you move through the story one step at a time instead of scrolling five pages.

import { useCallback, useEffect, useState } from 'react';
import s from '../../app/landing.module.css';
import Icon from '../Icons';

export function NextArrow({ to, label }) {
  const go = () => document.getElementById(to)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  return (
    <div className={s.nextWrap}>
      <button type="button" className={s.next} onClick={go} aria-label={`Next: ${label}`}>
        <span>Next: {label}</span>
        <i aria-hidden><Icon name="arrowDown" size={18} strokeWidth={2.2} /></i>
      </button>
    </div>
  );
}

export default function HowItWorks({ ids, children }) {
  const [open, setOpen] = useState(false);
  const show = useCallback((target) => {
    setOpen(true);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      document.getElementById(target)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }));
  }, []);
  useEffect(() => {
    const check = () => {
      const h = window.location.hash.slice(1);
      if (h === 'how' || ids.includes(h)) show(h === 'how' ? ids[0] : h);
    };
    check();
    window.addEventListener('hashchange', check);
    return () => window.removeEventListener('hashchange', check);
  }, [ids, show]);

  return (
    <div id="how" className={s.how}>
      {!open && (
        <div className={s.howClosed}>
          <button type="button" className={s.howBtn} onClick={() => show(ids[0])} aria-expanded={false}>
            How it works <Icon name="arrowDown" size={18} strokeWidth={2.2} />
          </button>
          <p>One trip at three moments, what the data shows, and how the model was tested.</p>
        </div>
      )}
      {open && children}
    </div>
  );
}
