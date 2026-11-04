'use client';

// The landing page's live example: one real trip at three moments. Pick a moment and see which route the model
// calls safer, the reasons, and each block of the route colored by its crash risk. All numbers come from the model.

import { useState } from 'react';
import s from '../../app/landing.module.css';

const LEVEL = { low: '#248a3d', medium: '#f5a623', high: '#e3342f' };
const VERDICT = {
  safer: { text: 'Safer', cls: s.vSafer },
  similar: { text: 'About as safe', cls: s.vSimilar },
  riskier: { text: 'Riskier', cls: s.vRiskier },
  only: { text: 'Scored', cls: s.vSimilar },
  unscored: { text: 'No data', cls: s.vSimilar },
};

export default function TripDemo({ data }) {
  const [moment, setMoment] = useState(data.moments[0].key);
  const m = data.moments.find((x) => x.key === moment);
  const best = m.options.find((o) => o.verdict === 'safer') || m.options[0];
  const [pick, setPick] = useState(null);
  const selected = m.options.find((o) => o.id === pick) || best;
  const others = m.options.filter((o) => o.id !== selected.id);

  return (
    <div className={s.demo}>
      <div className={s.segmented} role="tablist" aria-label="Moment of the trip">
        {data.moments.map((x) => (
          <button
            key={x.key} type="button" role="tab" aria-selected={x.key === moment}
            className={x.key === moment ? s.segOn : ''} onClick={() => { setMoment(x.key); setPick(null); }}
          >
            <span>{x.title}</span>
            <small>{x.sub}</small>
          </button>
        ))}
      </div>

      <div className={s.demoStage}>
        <div className={s.phone} aria-label="Map of the two routes">
          <div className={s.phoneScreen}>
            <div className={s.phoneMap}>
              <svg viewBox={`0 0 ${data.width} ${data.height}`} preserveAspectRatio="xMidYMid slice" aria-hidden>
                <rect width={data.width} height={data.height} fill="#f2efe9" />
                {/* the streets: one path, drawn twice (white casing, then a thin grey line) without repeating its data */}
                <defs>{data.network.map((d, i) => <path key={i} id={`demo-net-${i}`} d={d} fill="none" strokeLinecap="round" strokeLinejoin="round" />)}</defs>
                {data.network.map((d, i) => <use key={i} href={`#demo-net-${i}`} stroke="#ffffff" strokeWidth="5" />)}
                {data.network.map((d, i) => <use key={`n${i}`} href={`#demo-net-${i}`} stroke="#d9d4cb" strokeWidth="1.4" />)}
                {others.map((o) => (
                  <g key={o.id} onClick={() => setPick(o.id)} style={{ cursor: 'pointer' }}>
                    <path d={data.shapes[o.id]} stroke="#7d94d6" strokeWidth="9" fill="none" strokeLinecap="round" strokeLinejoin="round" />
                    <path d={data.shapes[o.id]} stroke="#b4c4f2" strokeWidth="6" fill="none" strokeLinecap="round" strokeLinejoin="round" />
                  </g>
                ))}
                <path d={data.shapes[selected.id]} stroke="#0b4ea2" strokeWidth="10" fill="none" strokeLinecap="round" strokeLinejoin="round" />
                {selected.pieces.map((p, i) => (
                  <path key={i} d={p.d} stroke={LEVEL[p.level]} strokeWidth="6.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
                ))}
                <circle cx={data.ends.from[0]} cy={data.ends.from[1]} r="7" fill="#fff" stroke="#1d1d1f" strokeWidth="3.5" />
                <g transform={`translate(${data.ends.to[0]} ${data.ends.to[1]})`}>
                  <path d="M0 0C0 0 -9 -11 -9 -17a9 9 0 0 1 18 0C9 -11 0 0 0 0Z" fill="#e3342f" stroke="#a61b17" strokeWidth="1" />
                  <circle cx="0" cy="-17" r="3.3" fill="#7a0d0b" />
                </g>
              </svg>
              {m.options.map((o) => {
                const b = data.bubbles[o.id];
                const v = VERDICT[o.verdict];
                return (
                  <button
                    key={o.id} type="button" onClick={() => setPick(o.id)}
                    className={`${s.bubble} ${b.side === 'left' ? s.bubbleLeft : s.bubbleRight} ${o.id === selected.id ? s.bubbleOn : ''}`}
                    style={{ left: `${(b.x / data.width) * 100}%`, top: `${(b.y / data.height) * 100}%` }}
                  >
                    <b>{o.miles} mi</b><span className={v.cls}>{v.text}</span>
                  </button>
                );
              })}
              <span className={s.mapLabel} style={{ left: `${(data.ends.from[0] / data.width) * 100}%`, top: `${(data.ends.from[1] / data.height) * 100}%` }}>{data.ends.fromName}</span>
              <span className={s.mapLabel} style={{ left: `${(data.ends.to[0] / data.width) * 100}%`, top: `${(data.ends.to[1] / data.height) * 100}%` }}>{data.ends.toName}</span>
            </div>
            <div className={s.sheet}>
              <div className={s.grabber} />
              <div className={s.sheetRow}>
                <strong>{selected.via}</strong>
                <span className={`${s.vpill} ${VERDICT[selected.verdict].cls}`}>{VERDICT[selected.verdict].text}</span>
              </div>
              <p>{selected.verdictText}</p>
              <a href="/plan" className={s.go}>Plan this trip</a>
            </div>
          </div>
        </div>

        <div className={s.demoText}>
          <p className={s.demoMoment}>{m.conditions.join(' · ')}</p>
          <h3 className={s.demoHeadline}>{m.headline}</h3>
          <div className={s.demoCards}>
            {m.options.map((o) => {
              const v = VERDICT[o.verdict];
              return (
                <button key={o.id} type="button" className={`${s.demoCard} ${o.id === selected.id ? s.demoCardOn : ''}`} onClick={() => setPick(o.id)}>
                  <div className={s.demoCardTop}>
                    <span className={s.demoVia}>{o.via}</span>
                    <span className={`${s.vpill} ${v.cls}`}>{v.text}</span>
                  </div>
                  <p className={s.demoVerdict}>{o.verdictText}</p>
                  {o.because.length > 0 && <ul>{o.because.map((b) => <li key={b}>{b}</li>)}</ul>}
                  <p className={s.demoMeta}>{o.miles} mi · risk level {o.label}</p>
                </button>
              );
            })}
          </div>
          <p className={s.demoKey}>
            <i style={{ background: LEVEL.low }} />lower <i style={{ background: LEVEL.medium }} />medium
            <i style={{ background: LEVEL.high }} />higher crash risk, block by block on the selected route
          </p>
        </div>
      </div>
    </div>
  );
}
