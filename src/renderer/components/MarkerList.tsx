import type { SessionMarker } from '../../gui/protocol.js';
import { formatClock, markerInfo } from '../format';

export function MarkerList({
  markers,
  activeIdx,
  onSeek,
  canSeek,
}: {
  markers: SessionMarker[];
  activeIdx: number;
  onSeek: (m: SessionMarker) => void;
  canSeek: boolean;
}) {
  if (markers.length === 0) return <div className="markers-empty">No markers here.</div>;
  return (
    <div className="markers">
      <table>
        <thead>
          <tr>
            <th className="col-time">Time</th>
            <th className="col-type">Event</th>
            <th>Details</th>
          </tr>
        </thead>
        <tbody>
          {markers.map((m, i) => {
            const info = markerInfo(m.type);
            return (
              <tr
                key={`${m.seq}-${i}`}
                className={`${i === activeIdx ? 'active' : ''}${canSeek ? ' seekable' : ''}`}
                onClick={() => canSeek && onSeek(m)}
              >
                <td className="col-time mono">{formatClock(m.videoTimeSec)}</td>
                <td className="col-type">
                  <span className={`swatch cat-${info.category}`} />
                  {info.label}
                </td>
                <td>{m.summary}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
