const SPARKS = [
  { left: "8%", size: 3, duration: 13, delay: 0 },
  { left: "19%", size: 2, duration: 17, delay: 4.5 },
  { left: "33%", size: 4, duration: 15, delay: 1.8 },
  { left: "44%", size: 2, duration: 19, delay: 7.2 },
  { left: "57%", size: 3, duration: 14, delay: 3.1 },
  { left: "68%", size: 2, duration: 18, delay: 9.4 },
  { left: "79%", size: 4, duration: 16, delay: 5.6 },
  { left: "91%", size: 3, duration: 12, delay: 2.3 },
];

/**
 * Золотой фон в духе C.M.P Awards: тёплая сцена, вертикальные золотые
 * нити-кулисы, мягкое боке и редкие падающие искры. Всё на CSS-анимациях
 * transform/opacity, без тяжёлых blur-фильтров.
 */
export function GoldBackground() {
  return (
    <div aria-hidden="true" className="cmp-bg">
      <div className="cmp-bg-curtain" />
      <div className="cmp-bg-bokeh" />
      <div className="cmp-bg-sparkles">
        {SPARKS.map((p, i) => (
          <span
            key={i}
            className="cmp-bg-spark"
            style={{
              left: p.left,
              width: `${p.size}px`,
              height: `${p.size}px`,
              animationDuration: `${p.duration}s`,
              animationDelay: `-${p.delay}s`,
            }}
          />
        ))}
      </div>
      <div className="cmp-bg-vignette" />
    </div>
  );
}
