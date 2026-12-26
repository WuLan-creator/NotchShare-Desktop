/* eIsland https://github.com/JNTMTMTM/eIsland
 * Copyright (C) 2026 NotchShare contributors. GPL-3.0-or-later.
 */
/** @file TodoDeadlinePicker.tsx
 * @description Local calendar controls and keyboard accessible time wheels.
 * @author NotchShare contributors
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

/** Selecting another month clamps the day, instead of silently jumping months. */
export function datePart(date: Date, part: 'year'|'month'|'day', value: number): Date {
  const year = part === 'year' ? value : date.getFullYear();
  const month = part === 'month' ? value : date.getMonth();
  const day = Math.min(part === 'day' ? value : date.getDate(), new Date(year, month + 1, 0).getDate());
  return new Date(year, month, day, date.getHours(), date.getMinutes());
}

const dateParts = ['year','month','day'] as const;
type DatePart = typeof dateParts[number];

/** Keep all date options inside the island window so they use its normal hit area. */
export function DateFields({ date, change }: {date: Date; change: (date: Date)=>void}) {
  const { t } = useTranslation();
  const optionsId = useId();
  const [open,setOpen] = useState<DatePart|null>(null);
  const fields = useRef<HTMLDivElement>(null);
  const options = useRef<HTMLDivElement>(null);
  const year = date.getFullYear();
  const currentYear = new Date().getFullYear();
  const ranges = {
    year:{value:year,start:Math.min(currentYear-5,year),end:Math.max(currentYear+30,year)},
    month:{value:date.getMonth(),start:0,end:11},
    day:{value:date.getDate(),start:1,end:new Date(year,date.getMonth()+1,0).getDate()},
  };
  const active = open===null?null:ranges[open];
  const label = (part:DatePart) => t('notchDeadline.'+part);
  const display = (part:DatePart,value:number) => part==='month'?value+1:value;
  useLayoutEffect(()=>{
    const selected = options.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    selected?.scrollIntoView({block:'nearest'});
    selected?.focus({preventScroll:true});
  },[open]);
  return <div ref={fields}>
    <div className="notch-date-fields">{dateParts.map(part => {
      const {value,start,end}=ranges[part];
      return <button type="button" key={part} data-date-part={part} value={value}
        aria-expanded={open===part} aria-controls={open===part?optionsId:undefined}
        onClick={()=>setOpen(open===part?null:part)}
        onWheel={e=>{e.stopPropagation();if(e.deltaY)change(datePart(date,part,Math.max(start,Math.min(end,value+Math.sign(e.deltaY)))));}}>
        {label(part)} {display(part,value)}
      </button>;
    })}</div>
    {open&&active&&<div id={optionsId} ref={options} role="group" aria-label={label(open)} className="notch-date-options" data-date-options={open}>
      {Array.from({length:active.end-active.start+1},(_,i)=>{
        const value=i+active.start;
        return <button type="button" key={value} data-date-value={value} aria-pressed={value===active.value}
          onClick={()=>{
            change(datePart(date,open,value));setOpen(null);
            fields.current?.querySelector<HTMLElement>('[data-date-part="'+open+'"]')?.focus({preventScroll:true});
          }}>{display(open,value)}</button>;
      })}
    </div>}
  </div>;
}

function TimeWheel({ label, value, count, change }: {label:string;value:number;count:number;change:(value:number)=>void}) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; y: number; value: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const select = (next: number) => change(Math.max(0, Math.min(count - 1, next)));

  useLayoutEffect(() => {
    const wheel = ref.current;
    if (!wheel) return;
    const rowHeight = (wheel.firstElementChild as HTMLElement).offsetHeight;
    wheel.scrollTop = value * rowHeight;
    const step = (event: WheelEvent) => {
      if (event.ctrlKey || !event.deltaY) return;
      event.preventDefault();
      event.stopPropagation();
      select(value + Math.sign(event.deltaY));
    };
    wheel.addEventListener('wheel', step, { passive: false });
    return () => wheel.removeEventListener('wheel', step);
  }, [value, count, change]);

  return <div className="notch-wheel-column"><small>{label}</small><div className="notch-time-wheel" data-wheel role="spinbutton" tabIndex={0}
    aria-label={label} aria-valuemin={0} aria-valuemax={count - 1} aria-valuenow={value} ref={ref}
    onKeyDown={event => {
      const keys: Record<string, number> = { ArrowUp: value - 1, ArrowDown: value + 1, Home: 0, End: count - 1 };
      const next = keys[event.key];
      if (next === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      select(next);
    }}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.focus({ preventScroll: true });
      suppressClick.current = false;
      drag.current = { id: event.pointerId, y: event.clientY, value, moved: false };
      (event.target as HTMLElement).setPointerCapture(event.pointerId);
    }}
    onPointerMove={event => {
      const start = drag.current;
      if (!start || start.id !== event.pointerId) return;
      const distance = start.y - event.clientY;
      if (Math.abs(distance) < 4 && !start.moved) return;
      start.moved = true;
      const rowHeight = event.currentTarget.firstElementChild!.getBoundingClientRect().height;
      if (rowHeight > 0) select(start.value + Math.round(distance / rowHeight));
    }}
    onLostPointerCapture={() => {
      suppressClick.current = drag.current?.moved === true;
      drag.current = null;
    }}
    onClickCapture={event => {
      if (!suppressClick.current) return;
      suppressClick.current = false;
      event.stopPropagation();
    }}>
    {Array.from({length:count},(_,n)=><button type="button" tabIndex={-1} key={n} aria-pressed={n===value} onClick={()=>select(n)}>{String(n).padStart(2,'0')}</button>)}
  </div></div>;
}

/** Confirm is the only creation path; closing the dialog leaves the draft intact. */
export function TodoDeadlinePicker({ initial, confirm, cancel, nextReminder = false, submissionError }: {
  initial?: number | null;
  confirm: (time: number) => void;
  cancel: () => void;
  nextReminder?: boolean;
  submissionError?: string;
}) {
  const { t } = useTranslation();
  const [date,setDate] = useState(()=>new Date(initial || Math.ceil((Date.now()+3600000)/60000)*60000));
  const [invalidTime, setInvalidTime] = useState(false);
  const [elapsed, setElapsed] = useState(false);
  const title = t(nextReminder ? 'notchDeadline.nextReminder' : 'notchDeadline.title');
  const past = nextReminder && date.getTime() <= Date.now();
  const ref=useRef<HTMLDivElement>(null);
  const cancelRef=useRef(cancel);
  cancelRef.current=cancel;
  useEffect(()=>{
    const previous=document.activeElement as HTMLElement|null;
    ref.current?.querySelector<HTMLElement>('[data-date-part]')?.focus();
    const hold=window.notchCandidate?.todoDeadlineFocus;
    void hold?.(true);
    const trap=(e:KeyboardEvent)=>{
      if(e.key==='Escape'){
        e.preventDefault();e.stopImmediatePropagation();
        const expanded=ref.current?.querySelector<HTMLButtonElement>('[data-date-part][aria-expanded="true"]');
        if(expanded){expanded.click();expanded.focus({preventScroll:true});}
        else cancelRef.current();
        return;
      }
      if(e.key!=='Tab')return;
      e.stopImmediatePropagation();
      const items=Array.from(ref.current?.querySelectorAll<HTMLElement>('select,button:not([tabindex="-1"]),[tabindex="0"]')||[]);
      const index=items.indexOf(document.activeElement as HTMLElement);
      e.preventDefault();items[(index+(e.shiftKey?-1:1)+items.length)%items.length]?.focus();
    };
    window.addEventListener('keydown',trap,true);
    return()=>{window.removeEventListener('keydown',trap,true);void hold?.(false);previous?.focus();};
  },[]);
  const time=(part:'hour'|'minute',value:number)=>{
    const next=new Date(date);if(part==='hour')next.setHours(value);else next.setMinutes(value);
    setInvalidTime(part==='hour'?next.getHours()!==value:next.getMinutes()!==value);setElapsed(false);setDate(next);
  };
  return <div className="notch-deadline-overlay" data-deadline-picker role="dialog" aria-modal="true" aria-label={title} ref={ref}>
    <div className="notch-deadline-card settings-card">
      <strong>{title}</strong>
      <DateFields date={date} change={d=>{setDate(d);setInvalidTime(false);setElapsed(false);}}/>
      <div className="notch-time-wheels">
        <TimeWheel label={t('notchDeadline.hour')} value={date.getHours()} count={24} change={v=>time('hour',v)}/>
        <span aria-hidden="true">:</span>
        <TimeWheel label={t('notchDeadline.minute')} value={date.getMinutes()} count={60} change={v=>time('minute',v)}/>
      </div>
      {(invalidTime || past || elapsed || submissionError) && <small role="alert">
        {invalidTime ? t('notchDeadline.invalid') : past || elapsed ? t('notchDeadline.futureRequired') : submissionError}
      </small>}
      <div className="notch-deadline-actions">
        <button className="settings-button" type="button" onClick={cancel}>{t('notchDeadline.cancel')}</button>
        <button className="settings-button" type="button" data-confirm-deadline disabled={invalidTime || past}
          onClick={() => {
            if (nextReminder && date.getTime() <= Date.now()) setElapsed(true);
            else confirm(date.getTime());
          }}>{t('notchDeadline.confirm')}</button>
      </div>
    </div>
  </div>;
}
