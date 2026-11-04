'use client';

// The home page's trip box: type where you start and where you're going, and the planner opens with that trip.

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import s from '../../app/landing.module.css';

export default function HomeSearch({ places }) {
  const router = useRouter();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const go = (e) => {
    e.preventDefault();
    const q = new URLSearchParams({ from: from.trim() || places[0], to: to.trim() || places[3] || places[1] });
    router.push(`/plan?${q}`);
  };
  return (
    <form className={s.search} onSubmit={go} role="search" aria-label="Plan a trip">
      <datalist id="home-places">{places.map((p) => <option key={p} value={p} />)}</datalist>
      <label className={s.searchField}>
        <span className={s.dotStart} aria-hidden />
        <input list="home-places" value={from} onChange={(e) => setFrom(e.target.value)} placeholder={`From: ${places[0]}`} aria-label="Starting point" />
      </label>
      <label className={s.searchField}>
        <span className={s.dotEnd} aria-hidden />
        <input list="home-places" value={to} onChange={(e) => setTo(e.target.value)} placeholder="To: where are you going?" aria-label="Destination" />
      </label>
      <button type="submit" className={s.searchGo}>Check routes</button>
    </form>
  );
}
