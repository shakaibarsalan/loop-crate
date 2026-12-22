import { type KeyboardEvent, type PointerEvent, useEffect, useMemo, useRef } from "react";

const BAR = 2;
const GAP = 1;

interface Props {
  name: string;
  peaks: string;
  seconds: number;
  /** Null when this sample isn't the one in the player. Otherwise called on every frame while it plays. */
  position: (() => number) | null;
  playing: boolean;
  onSeek: (at: number) => void;
}

/** Drawn on a canvas because a page shows thousands of bars. The playhead moves without React noticing. */
export function Waveform({ name, peaks, seconds, position, playing, onSeek }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const columns = useMemo(() => Int8Array.from(atob(peaks), (c) => c.charCodeAt(0)), [peaks]);

  useEffect(() => {
    const element = canvas.current;
    const paint = element?.getContext("2d");
    if (!element || !paint) return;

    let frame = 0;
    const draw = () => {
      const { width, height } = element.getBoundingClientRect();
      const scale = window.devicePixelRatio;
      const [w, h] = [Math.round(width * scale), Math.round(height * scale)];
      if (element.width !== w || element.height !== h) Object.assign(element, { width: w, height: h });
      paint.setTransform(scale, 0, 0, scale, 0, 0);
      paint.clearRect(0, 0, width, height);

      const style = getComputedStyle(element);
      const [before, after] = [style.getPropertyValue("--accent"), style.getPropertyValue("--wave")];
      const played = (position?.() ?? 0) * width;
      const bars = Math.floor(width / (BAR + GAP));
      for (let i = 0; i < bars; i++) {
        const [low, high] = loudest(columns, i / bars, (i + 1) / bars);
        const x = i * (BAR + GAP);
        const top = (1 - high / 127) * (height / 2);
        const bottom = (1 - low / 127) * (height / 2);
        paint.fillStyle = x < played ? before : after;
        paint.fillRect(x, Math.min(top, height / 2 - 0.5), BAR, Math.max(bottom - top, 1));
      }
      if (playing) frame = requestAnimationFrame(draw);
    };
    draw();

    const resized = new ResizeObserver(() => !playing && draw());
    resized.observe(element);
    const theme = matchMedia("(prefers-color-scheme: light)");
    theme.addEventListener("change", draw);
    return () => {
      cancelAnimationFrame(frame);
      resized.disconnect();
      theme.removeEventListener("change", draw);
    };
  }, [columns, position, playing]);

  const seek = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    onSeek(Math.min(Math.max((event.clientX - box.left) / box.width, 0), 0.999));
  };
  const step = (event: KeyboardEvent<HTMLDivElement>) => {
    const by = { ArrowLeft: -1 / 16, ArrowRight: 1 / 16 }[event.key];
    if (by === undefined) return;
    event.preventDefault();
    onSeek(Math.min(Math.max((position?.() ?? 0) + by, 0), 0.999));
  };

  const now = Math.round((position?.() ?? 0) * seconds * 10) / 10;
  return (
    <div
      className="wave"
      role="slider"
      tabIndex={0}
      aria-label={`Position in ${name}`}
      aria-valuemin={0}
      aria-valuemax={Math.round(seconds * 10) / 10}
      aria-valuenow={now}
      aria-valuetext={`${now} seconds`}
      onPointerDown={(event) => event.button === 0 && seek(event)}
      onKeyDown={step}
    >
      <canvas ref={canvas} />
    </div>
  );
}

function loudest(columns: Int8Array, from: number, to: number): [low: number, high: number] {
  const count = columns.length / 2;
  let low = 127;
  let high = -127;
  for (let i = Math.floor(from * count); i < Math.max(Math.ceil(to * count), Math.floor(from * count) + 1); i++) {
    low = Math.min(low, columns[i * 2] ?? 0);
    high = Math.max(high, columns[i * 2 + 1] ?? 0);
  }
  return [low, high];
}
