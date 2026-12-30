// The graphs of a server: CPU, memory, network and disk over the last hour, day, week or month.
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import type { UsagePoint } from '../../../src/vms/detail.types.ts';
import { get } from '../../shared/api.ts';
import { lang, t } from '../../shared/lang.ts';
import { bytes, fail } from '../../shared/ui.ts';

export type Timeframe = 'hour' | 'day' | 'week' | 'month';
type Series = keyof Omit<UsagePoint, 'time'>;
interface Chart {
  title: string;
  unit(value: number | null | undefined): string;
  /** A name and what it draws, one or two. */
  series: [string, Series][];
  /** The top of the scale. Without it: the round value just above the highest one. */
  max?: number;
}

const rate = (n: number | null | undefined) => (n == null ? '–' : `${bytes(n)}/s`);
const cpu = (x: number | null | undefined) => (x == null ? '–' : `${(x * 100).toFixed(x < 0.1 ? 1 : 0)}%`);

/** The round value just above the highest one: 1, 2, 5, 10… of B, KB, MB or GB. */
function roundMax(highest: number) {
  const unit = 1024 ** Math.max(1, Math.floor(Math.log(Math.max(1, highest)) / Math.log(1024)));
  return unit * ([1, 2, 5, 10, 20, 50, 100, 200, 500].find((n) => n * unit >= highest) ?? 1024);
}

/**
 * Minimal dependency-free SVG charts. The pointer, or the arrow keys, read the values of one moment on all of them.
 * It writes the HTML itself, as before React: every text in it is a number, a date or a word of this file.
 */
function drawCharts(el: HTMLElement, points: UsagePoint[], charts: Chart[], longRange: boolean) {
  const W = 300, H = 100, end = points.length - 1;
  if (end < 1) { el.innerHTML = `<p class="muted">${t('No data yet.')}</p>`; return; }
  const at = (i: number, full?: boolean) => new Date(points[i].time * 1000).toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-GB', full || longRange
    ? { day: 'numeric', month: 'short', ...(full && { hour: '2-digit', minute: '2-digit' }) } : { hour: '2-digit', minute: '2-digit' });
  const latest = (key: Series) => points.findLast((p) => p[key] != null)?.[key];
  const color = (i: number) => `var(--chart-${'ab'[i]})`;
  const maxOf = ({ series, max }: Chart) => max ?? roundMax(Math.max(0, ...series.flatMap(([, key]) => points.map((p) => p[key] ?? 0))));

  el.innerHTML = charts.map((chart) => {
    const { title, unit, series } = chart;
    const max = maxOf(chart);
    const lines = series.map(([, key], i) => {
      // A gap in the data (the server was off) is a gap in the line.
      const parts: [number, number][][] = [];
      points.forEach((p, j) => {
        const value = p[key];
        if (value == null) return;
        if (!j || points[j - 1][key] == null) parts.push([]);
        parts.at(-1)!.push([(j / end) * W, H - Math.min(1, value / max) * H]);
      });
      return parts.map((part) => {
        const line = part.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join('L');
        const area = series.length === 1 ? `<path d="M${part[0][0]},${H}L${line}L${part.at(-1)![0]},${H}Z" fill="${color(i)}" opacity="0.14"/>` : '';
        return `${area}<path d="M${line}" fill="none" stroke="${color(i)}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`;
      }).join('');
    }).join('');
    const now = series.map(([name, key]) => `${name} ${unit(latest(key))}`).join(', ');
    return `
      <figure class="chart">
        <h3>${title} ${series.length === 1 ? `<span>${unit(latest(series[0][1]))}${title === t('Memory') ? ` ${t('of {size}', { size: bytes(max) })}` : ''}</span>` : `<span class="legend">${
          series.map(([name, key], i) => `<span><i style="background:${color(i)}"></i>${name} <b>${unit(latest(key))}</b></span>`).join('')}</span>`}</h3>
        <div class="plot">
          <div class="plot-y" aria-hidden="true"><span>${unit(max)}</span><span>${unit(max / 2)}</span><span>0</span></div>
          <div class="plot-area" tabindex="0" role="img" aria-label="${title}. ${t('Now: {values}', { values: now })}">
            <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${lines}</svg>
            <div class="plot-cursor" hidden></div>
            <div class="plot-tip" role="status" hidden></div>
          </div>
          <div class="plot-x" aria-hidden="true">${[0, end >> 1, end].map((i) => `<span>${at(i)}</span>`).join('')}</div>
        </div>
      </figure>`;
  }).join('');

  const areas = [...el.querySelectorAll<HTMLElement>('.plot-area')];
  let shown = end;
  /** Shows the moment `i` with its values on `area`, or hides it everywhere. */
  const show = (area?: HTMLElement, i = shown) => {
    shown = Math.min(end, Math.max(0, i));
    for (const a of areas) {
      const [cursor, tip] = [a.querySelector<HTMLElement>('.plot-cursor')!, a.querySelector<HTMLElement>('.plot-tip')!];
      cursor.hidden = !area;
      tip.hidden = a !== area;
      cursor.style.left = `${(shown / end) * 100}%`;
    }
    if (!area) return;
    const { unit, series } = charts[areas.indexOf(area)];
    const tip = area.querySelector<HTMLElement>('.plot-tip')!;
    tip.innerHTML = `<div class="muted">${at(shown, true)}</div>${series.map(([name, key], n) =>
      `<div><i style="background:${color(n)}"></i><b>${unit(points[shown][key])}</b> ${name}</div>`).join('')}`;
    tip.style[shown > end / 2 ? 'right' : 'left'] = `calc(${(shown > end / 2 ? 1 - shown / end : shown / end) * 100}% + 10px)`;
    tip.style[shown > end / 2 ? 'left' : 'right'] = 'auto';
  };
  for (const area of areas) {
    const follow = (e: PointerEvent) => {
      const box = area.getBoundingClientRect();
      show(area, Math.round(((e.clientX - box.left) / box.width) * end));
    };
    area.addEventListener('pointermove', follow);
    area.addEventListener('pointerdown', follow);
    area.addEventListener('pointerleave', () => show());
    area.addEventListener('focus', () => area.matches(':focus-visible') && show(area, end));
    area.addEventListener('blur', () => show());
    area.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (step) { e.preventDefault(); show(area, shown + step); }
    });
  }
}

/** `maxmem`: the memory of the server, the top of its graph. `fresh` changes when the server was read again: the graphs too then. */
export function Charts({ vmid, timeframe, maxmem, fresh }: { vmid: number; timeframe: Timeframe; maxmem: number | null; fresh: number }) {
  const el = useRef<HTMLDivElement>(null);
  const usage = useQuery({ queryKey: ['usage', vmid, timeframe], queryFn: () => get<UsagePoint[]>(`/api/vms/${vmid}/rrd?timeframe=${timeframe}`) });
  const points = usage.data;
  const { refetch } = usage;

  useEffect(() => { if (usage.error) fail(usage.error); }, [usage.error]);
  // The first time, asking is already under way.
  const drawn = useRef(fresh);
  useEffect(() => { if (drawn.current !== fresh) { drawn.current = fresh; refetch(); } }, [fresh]);
  // Proxmox has a new point each minute. Not under the eyes of somebody who reads a value.
  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden && !document.querySelector('.plot-tip:not([hidden])')) refetch(); }, 60_000);
    return () => clearInterval(timer);
  }, [refetch]);

  useEffect(() => {
    if (!el.current) return;
    if (!points) { el.current.innerHTML = `<p class="muted">${t('Loading graphs…')}</p>`; return; }
    drawCharts(el.current, points, [
      { title: 'CPU', unit: cpu, series: [[t('Used'), 'cpu']], max: [0.1, 0.25, 0.5].find((m) => points.every((p) => (p.cpu ?? 0) <= m)) ?? 1 },
      { title: t('Memory'), unit: bytes, series: [[t('Used'), 'mem']], max: maxmem || points.findLast((p) => p.maxmem)?.maxmem || 1 },
      { title: t('Network'), unit: rate, series: [[t('Incoming'), 'netin'], [t('Outgoing'), 'netout']] },
      { title: t('Disk'), unit: rate, series: [[t('Read'), 'diskread'], [t('Written'), 'diskwrite']] },
    ], timeframe === 'week' || timeframe === 'month');
  }, [points, maxmem, timeframe]);

  // React leaves what is inside to drawCharts.
  return <div className="charts" id="charts" ref={el} />;
}
