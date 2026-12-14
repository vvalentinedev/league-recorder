import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import type { SessionMarker } from '../../gui/protocol.js';
import { formatClock, markerInfo } from '../format';
import {
  ZOOM_STEP,
  centerView,
  dragRange,
  isZoomed,
  panView,
  pctOf,
  rulerTicks,
  timeAt,
  zoomView,
  type RangeDrag,
  type Span,
} from '../timeline';

interface Props {
  duration: number;
  /** The part of the video shown across the timeline. */
  view: Span;
  time: number;
  markers: SessionMarker[];
  activeIdx: number;
  onSeek: (t: number) => void;
  onSeekMarker: (m: SessionMarker) => void;
  onViewChange: (v: Span) => void;
  /** The clip being chosen, if any. */
  range?: Span | null;
  onRangeChange?: (r: Span, kind: RangeDrag) => void;
}

const fraction = (el: HTMLElement, clientX: number) => {
  const r = el.getBoundingClientRect();
  return r.width > 0 ? (clientX - r.left) / r.width : 0;
};

export function Timeline({ duration, view, time, markers, activeIdx, onSeek, onSeekMarker, onViewChange, range, onRangeChange }: Props) {
  const trackRef = useRef<HTMLDivElement>(null);
  const scrubbing = useRef(false);

  // Wheel: Ctrl zooms around the pointer; plain scrolling pans a zoomed view. React's
  // wheel listeners are passive (they can't stop the page scrolling), so attach by hand.
  const wheelState = useRef({ view, duration, onViewChange });
  useEffect(() => {
    wheelState.current = { view, duration, onViewChange };
  });
  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const { view: v, duration: d, onViewChange: change } = wheelState.current;
      if (d <= 0) return;
      if (e.ctrlKey) {
        e.preventDefault();
        const anchor = timeAt(v, fraction(el, e.clientX));
        change(zoomView(v, d, e.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP, anchor));
      } else if (isZoomed(v, d)) {
        e.preventDefault();
        const px = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        change(panView(v, d, (px / el.clientWidth) * (v.end - v.start)));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  if (duration <= 0) return <div className="timeline empty" />;

  const pct = (t: number) => `${pctOf(view, t)}%`;
  const inView = (t: number) => t >= view.start && t <= view.end;
  const seekAt = (clientX: number) => trackRef.current && onSeek(timeAt(view, fraction(trackRef.current, clientX)));

  // Press and drag on the track scrubs.
  const onTrackDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    scrubbing.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    seekAt(e.clientX);
  };
  const onTrackMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (scrubbing.current) seekAt(e.clientX);
  };
  const onTrackUp = () => {
    scrubbing.current = false;
  };

  // Dragging a clip handle (or the clip itself). Times come from where the drag began, so they don't drift.
  const startRangeDrag = (kind: RangeDrag) => (e: ReactPointerEvent<HTMLElement>) => {
    if (!range || !onRangeChange || e.button !== 0) return;
    e.stopPropagation();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const origin = e.clientX;
    const orig = range;
    const width = trackRef.current?.clientWidth || 1;
    const span = view.end - view.start;
    const move = (ev: PointerEvent) => onRangeChange(dragRange(orig, kind, ((ev.clientX - origin) / width) * span, duration), kind);
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  const zoomed = isZoomed(view, duration);
  const ticks = rulerTicks(view);

  return (
    <div className="timeline-block">
      <div className="ruler">
        {ticks.map((t) => (
          <span key={t} style={{ left: pct(t) }}>
            {formatClock(t)}
          </span>
        ))}
      </div>
      <div
        ref={trackRef}
        className="timeline"
        onPointerDown={onTrackDown}
        onPointerMove={onTrackMove}
        onPointerUp={onTrackUp}
        onPointerCancel={onTrackUp}
      >
        <div className="timeline-progress" style={{ width: `${Math.max(0, Math.min(100, pctOf(view, time)))}%` }} />
        {ticks.map((t) => (
          <div key={t} className="grid-line" style={{ left: pct(t) }} />
        ))}
        {markers.map((m, i) => {
          if (!inView(m.videoTimeSec)) return null;
          const info = markerInfo(m.type);
          return (
            <button
              key={`${m.seq}-${i}`}
              className={`tick cat-${info.category}${i === activeIdx ? ' active' : ''}`}
              style={{ left: pct(m.videoTimeSec) }}
              title={`${formatClock(m.videoTimeSec)} · ${info.label}: ${m.summary}`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onSeekMarker(m);
              }}
            />
          );
        })}
        {range && (
          <div
            className="clip-range"
            style={{ left: pct(range.start), width: `${pctOf(view, range.end) - pctOf(view, range.start)}%` }}
            onPointerDown={startRangeDrag('move')}
            title="Drag to move the clip"
          >
            <span className="clip-handle start" onPointerDown={startRangeDrag('start')} title="Drag to change the start" />
            <span className="clip-handle end" onPointerDown={startRangeDrag('end')} title="Drag to change the end" />
          </div>
        )}
        {inView(time) && <div className="playhead" style={{ left: pct(time) }} />}
      </div>
      {zoomed && <Overview duration={duration} view={view} time={time} range={range ?? null} onViewChange={onViewChange} />}
    </div>
  );
}

/** The whole video in miniature, with the zoomed part as a box you can drag. */
function Overview({ duration, view, time, range, onViewChange }: { duration: number; view: Span; time: number; range: Span | null; onViewChange: (v: Span) => void }) {
  const full = { start: 0, end: duration };
  const pct = (t: number) => `${pctOf(full, t)}%`;
  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const go = (clientX: number) => onViewChange(centerView(view, duration, timeAt(full, fraction(el, clientX))));
    go(e.clientX);
    const move = (ev: PointerEvent) => go(ev.clientX);
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  return (
    <div className="overview" onPointerDown={onDown} title="Drag to move the zoomed part">
      {range && <div className="overview-range" style={{ left: pct(range.start), width: `${pctOf(full, range.end) - pctOf(full, range.start)}%` }} />}
      <div className="overview-window" style={{ left: pct(view.start), width: `${pctOf(full, view.end) - pctOf(full, view.start)}%` }} />
      <div className="overview-playhead" style={{ left: pct(time) }} />
    </div>
  );
}
