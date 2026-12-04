import { useEffect, useRef, useState } from 'react';

function useWidth() {
  const ref = useRef(null);
  const [width, setWidth] = useState(560);
  useEffect(() => {
    if (!ref.current || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(260, Math.floor(entry.contentRect.width))));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

function niceMax(value) {
  if (value <= 4) return 4;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const steps = [1, 2, 2.5, 5, 10];
  for (const step of steps) {
    const candidate = Math.ceil(value / (step * magnitude)) * step * magnitude;
    if (candidate / (step * magnitude) <= 5) return candidate;
  }
  return Math.ceil(value / magnitude) * magnitude;
}

/** Path for a bar whose top corners are rounded (data end) and bottom sits on the baseline. */
function topRoundedRect(x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h);
  if (h <= 0) return '';
  return `M${x},${y + h}V${y + radius}Q${x},${y} ${x + radius},${y}H${x + w - radius}Q${x + w},${y} ${x + w},${y + radius}V${y + h}Z`;
}

/**
 * Daily questions, stacked: answered (series 1) + not answered (series 2).
 * Hover/focus a day for its numbers; "表格" switches to a data table.
 */
export function DailyQuestionsChart({ daily = [], title = '每日提問（近 14 天）' }) {
  const [ref, width] = useWidth();
  const [hover, setHover] = useState(null);
  const [asTable, setAsTable] = useState(false);
  const height = 220;
  const margin = { top: 14, right: 8, bottom: 28, left: 34 };
  const innerW = width - margin.left - margin.right;
  const innerH = height - margin.top - margin.bottom;
  const rows = daily.map((d) => ({ date: d.date, answered: d.answered, other: Math.max(0, d.count - d.answered), total: d.count }));
  const max = niceMax(Math.max(1, ...rows.map((r) => r.total)));
  const ticks = [0, max / 4, max / 2, (3 * max) / 4, max].filter((t) => Number.isInteger(t));
  const band = rows.length ? innerW / rows.length : innerW;
  const barW = Math.max(6, Math.min(28, band * 0.62));
  const y = (v) => margin.top + innerH - (v / max) * innerH;
  const hovered = hover !== null ? rows[hover] : null;
  const label = (date) => date.slice(5).replace('-', '/');

  return (
    <figure className="chart" ref={ref}>
      <figcaption className="chart-head">
        <span className="chart-title">{title}</span>
        <div className="chart-legend">
          <span className="legend-item">
            <span className="legend-swatch series-1" aria-hidden="true" />
            已回答
          </span>
          <span className="legend-item">
            <span className="legend-swatch series-2" aria-hidden="true" />
            未回答（資料不足／失敗）
          </span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAsTable((v) => !v)} aria-pressed={asTable}>
            {asTable ? '圖表' : '表格'}
          </button>
        </div>
      </figcaption>
      {asTable ? (
        <div className="table-wrap">
          <table className="table table-compact">
            <thead>
              <tr>
                <th>日期</th>
                <th className="num">已回答</th>
                <th className="num">未回答</th>
                <th className="num">合計</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.date}>
                  <td>{r.date}</td>
                  <td className="num">{r.answered}</td>
                  <td className="num">{r.other}</td>
                  <td className="num">{r.total}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="chart-plot">
          <svg width={width} height={height} role="img" aria-label={`${title}，共 ${rows.reduce((s, r) => s + r.total, 0)} 題`}>
            {ticks.map((t) => (
              <g key={t}>
                <line className="grid" x1={margin.left} x2={width - margin.right} y1={y(t)} y2={y(t)} />
                <text className="axis" x={margin.left - 8} y={y(t)} dy="0.32em" textAnchor="end">
                  {t}
                </text>
              </g>
            ))}
            {rows.map((r, i) => {
              const cx = margin.left + band * i + band / 2;
              const x = cx - barW / 2;
              const answeredH = (r.answered / max) * innerH;
              const otherH = (r.other / max) * innerH;
              const gap = r.answered > 0 && r.other > 0 ? 2 : 0;
              const showTick = rows.length <= 8 || i % 2 === rows.length % 2 || i === rows.length - 1;
              return (
                <g key={r.date} className={hover === i ? 'bar-hover' : undefined}>
                  {r.other > 0 && r.answered === 0 ? (
                    <path className="mark series-2" d={topRoundedRect(x, y(r.total), barW, otherH, 4)} />
                  ) : null}
                  {r.answered > 0 ? (
                    <path
                      className="mark series-1"
                      d={r.other > 0 ? `M${x},${y(0)}V${y(r.answered)}H${x + barW}V${y(0)}Z` : topRoundedRect(x, y(r.answered), barW, answeredH, 4)}
                    />
                  ) : null}
                  {r.other > 0 && r.answered > 0 ? (
                    <path className="mark series-2" d={topRoundedRect(x, y(r.total), barW, Math.max(0, otherH - gap), 4)} />
                  ) : null}
                  {showTick ? (
                    <text className="axis" x={cx} y={height - 8} textAnchor="middle">
                      {label(r.date)}
                    </text>
                  ) : null}
                  <rect
                    className="hit"
                    x={margin.left + band * i}
                    y={margin.top}
                    width={band}
                    height={innerH}
                    tabIndex={0}
                    aria-label={`${r.date}：已回答 ${r.answered}，未回答 ${r.other}`}
                    onMouseEnter={() => setHover(i)}
                    onMouseLeave={() => setHover(null)}
                    onFocus={() => setHover(i)}
                    onBlur={() => setHover(null)}
                  />
                </g>
              );
            })}
            <line className="baseline" x1={margin.left} x2={width - margin.right} y1={y(0)} y2={y(0)} />
          </svg>
          {hovered ? (
            <div
              className="chart-tooltip"
              style={{
                left: Math.min(width - 170, Math.max(0, margin.left + band * hover + band / 2 - 80)),
                top: Math.max(0, y(hovered.total) - 86),
              }}
            >
              <strong>{hovered.date}</strong>
              <div className="tooltip-row">
                <span className="legend-swatch series-1" aria-hidden="true" />
                已回答 <b>{hovered.answered}</b>
              </div>
              <div className="tooltip-row">
                <span className="legend-swatch series-2" aria-hidden="true" />
                未回答 <b>{hovered.other}</b>
              </div>
              <div className="tooltip-row muted">合計 {hovered.total}</div>
            </div>
          ) : null}
        </div>
      )}
    </figure>
  );
}

/** Ranked list with inline bars; the number is printed, the bar reinforces it. */
export function RankBars({ items, valueKey = 'count', labelKey = 'label', suffix = '', renderMeta }) {
  const max = Math.max(1, ...items.map((item) => Number(item[valueKey]) || 0));
  return (
    <ol className="rank">
      {items.map((item, index) => {
        const value = Number(item[valueKey]) || 0;
        return (
          <li key={`${item[labelKey]}-${index}`} className="rank-row">
            <div className="rank-text">
              <span className="rank-no">{index + 1}</span>
              <span className="rank-label" title={item[labelKey]}>
                {item[labelKey]}
              </span>
              <span className="rank-value">
                {value}
                {suffix}
              </span>
            </div>
            <div className="rank-track" aria-hidden="true">
              <div className="rank-fill" style={{ width: `${(value / max) * 100}%` }} />
            </div>
            {renderMeta ? <div className="rank-meta">{renderMeta(item)}</div> : null}
          </li>
        );
      })}
    </ol>
  );
}
