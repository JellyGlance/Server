// A small trend line of plays per period under a summary number: oldest on the left, the current
// period last. One series in the theme colour; each period has a hover target with its own label.
export default function PeriodSparkline({ values = [], days = 30, width = 112, height = 26, label = "Plays per period" }) {
  if (values.length < 2) return null;
  const series = [...values].reverse(); // the API sends newest first
  const max = Math.max(...series, 1);
  const pad = 3;
  const step = (width - pad * 2) / (series.length - 1);
  const x = (index) => pad + index * step;
  const y = (value) => height - pad - (value / max) * (height - pad * 2);
  const points = series.map((value, index) => `${x(index).toFixed(1)},${y(value).toFixed(1)}`).join(" ");
  const periodName = (index) => {
    const back = series.length - 1 - index;
    return back === 0 ? `Last ${days} days` : `${back * days + 1}–${(back + 1) * days} days ago`;
  };
  return (
    <svg className="stats-sparkline" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${label}: ${series.join(", ")}`}>
      <polyline points={points} fill="none" stroke="var(--primary-color)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x(series.length - 1)} cy={y(series[series.length - 1])} r="2.5" fill="var(--primary-color)" stroke="var(--secondary-background-color)" strokeWidth="1.5" />
      {series.map((value, index) => (
        <rect key={index} x={x(index) - step / 2} y="0" width={step} height={height} fill="transparent">
          <title>{`${periodName(index)}: ${value.toLocaleString()} plays`}</title>
        </rect>
      ))}
    </svg>
  );
}
