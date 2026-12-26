import React, { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { createRoot } from 'react-dom/client';
import type { ProbeState } from '../sdk/probe';
import { text } from './i18n';
import './probe.css';

function Probe() {
  const sdk = window.notchProbe;
  const [state, setState] = useState<ProbeState>('compact');
  const [p95, setP95] = useState<number | null>(null);
  const element = useRef<HTMLElement>(null);
  const reduced = useReducedMotion() === true;
  const animation = useRef({ id: 0, last: 0, frames: [] as number[] });
  function change(next: ProbeState) { sdk.state(next); setState(next); if (reduced) sdk.animation({frames: [], reduced: true}); }
  function animationStart() {
    const data = animation.current;
    cancelAnimationFrame(data.id); data.last = performance.now(); data.frames = [];
    function sample(now: number) {
      data.frames.push(now-data.last); data.last=now;
      if (data.frames.length < 300) data.id=requestAnimationFrame(sample);
    }
    data.id=requestAnimationFrame(sample);
  }
  function animationEnd() {
    cancelAnimationFrame(animation.current.id);
    sdk.animation({frames: animation.current.frames, reduced});
  }
  useEffect(() => {
    const node = element.current;
    if (!node) return;
    const report = () => {
      const box = node.getBoundingClientRect();
      sdk.hitArea({x: box.x, y: box.y, width: box.width, height: box.height,
        radius: Number.parseFloat(getComputedStyle(node).borderTopLeftRadius)});
    };
    const observer = new ResizeObserver(report); observer.observe(node); report();
    return () => observer.disconnect();
  }, [sdk]);
  useEffect(() => sdk.onActivate(() => {
    change('expanded'); requestAnimationFrame(() => element.current?.querySelector<HTMLButtonElement>('button')?.focus());
  }), [sdk]);
  useEffect(() => () => cancelAnimationFrame(animation.current.id), []);
  useEffect(() => {
    let id = 0, last = performance.now(); const frames: number[] = [];
    function frame(now: number) {
      if (frames.length < 240) { frames.push(now - last); last = now; }
      if (frames.length === 240) {
        sdk.metrics(frames); setP95([...frames].sort((a, b) => a - b)[Math.ceil(frames.length * .95) - 1]);
        return;
      }
      id = requestAnimationFrame(frame);
    }
    id = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(id);
  }, [sdk]);
  useEffect(() => {
    function key(e: KeyboardEvent) { if (e.key === 'Escape') change('compact'); }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  return <motion.main ref={element} className={state} aria-label={text.name}
    initial={false} animate={{width: state === 'compact' ? 160 : 560, height: state === 'compact' ? 32 : 340, borderRadius: state === 'compact' ? 16 : 20}}
    transition={reduced ? {duration: 0} : {type: 'spring', stiffness: 340, damping: 28}}
    onAnimationStart={animationStart} onAnimationComplete={animationEnd}>
    <button className="pill" aria-label={text.expand} aria-expanded={state === 'expanded'} title={text.keyboard} onClick={() => change(state === 'compact' ? 'expanded' : 'compact')}>
      <span className="pulse" aria-hidden="true" />{text.compact}
    </button>
    {state === 'expanded' && <section aria-label={text.name}>
      <h1>{text.name}</h1><p>{text.details}</p>
      <dl><dt>{text.sandbox}</dt><dd>{sdk.info.sandboxed ? text.on : text.off}</dd>
        <dt>Electron</dt><dd>{sdk.info.electron} · {sdk.info.platform}</dd>
        <dt>{text.frames}</dt><dd>{p95 === null ? '—' : `${p95.toFixed(2)} ms`}</dd></dl>
      <p>{text.hint}</p><button onClick={sdk.close}>{text.close}</button>
    </section>}
  </motion.main>;
}
const root = document.getElementById('root');
if (!root) throw new Error('Probe root missing');
createRoot(root).render(<Probe />);
