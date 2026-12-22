import type { SampleJson } from "./api.ts";
import type { Player, PlayerState } from "./player.ts";
import { Waveform } from "./Waveform.tsx";

interface Props {
  sample: SampleJson;
  player: Player;
  /** Null unless this is the sample in the player. */
  state: PlayerState | null;
  selected: boolean;
  onSelect: () => void;
  onDelete: (() => void) | null;
}

export function SampleRow({ sample, player, state, selected, onSelect, onDelete }: Props) {
  const playing = state?.playing ?? false;
  const { name, seconds, peaks } = sample;

  return (
    <li id={sample.id} className={selected ? "sample selected" : "sample"} onPointerDown={onSelect}>
      <button type="button" className="play" disabled={sample.status !== "ready"} aria-label={`${playing ? "Pause" : "Play"} ${name}`} aria-busy={state?.loading ?? false} onClick={() => player.toggle(sample)}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d={playing ? "M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" : "M8 5.2v13.6L19 12z"} />
        </svg>
      </button>

      <div className="about">
        <span className="name" title={name}>
          {name.replace(/\.wav$/i, "")}
        </span>
        <span className="note" title={sample.status === "ready" ? details(sample) : undefined}>
          {state?.error ?? (sample.status === "failed" ? sample.error : sample.status === "processing" ? "Listening to it…" : length(sample))}
        </span>
      </div>

      {peaks && seconds !== null ? (
        <Waveform name={name} peaks={peaks} seconds={seconds} position={state ? () => player.position() : null} playing={playing} onSeek={(at) => player.play(sample, at)} />
      ) : (
        <div className={sample.status === "processing" ? "wave waiting" : "wave"} />
      )}

      <div className="bpm">{sample.bpm !== null && <span>{Number.isInteger(sample.bpm) ? sample.bpm : sample.bpm.toFixed(1)}</span>}</div>

      {onDelete && (
        <button type="button" className="quiet delete" aria-label={`Delete ${name}`} onClick={onDelete}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6.4 5 5 6.4l5.6 5.6L5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6L19 6.4 17.6 5 12 10.6z" />
          </svg>
        </button>
      )}
    </li>
  );
}

/** Producers count in bars. Show those when the length comes out even. */
function length({ seconds, bpm }: SampleJson): string {
  if (seconds === null) return "";
  const time = seconds < 60 ? `${seconds.toFixed(seconds < 10 ? 2 : 1)} s` : `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
  const bars = bpm ? (seconds * bpm) / 240 : 0;
  const even = Math.round(bars);
  return even >= 1 && Math.abs(bars - even) < 0.02 ? `${even} ${even === 1 ? "bar" : "bars"}, ${time}` : time;
}

function details(s: SampleJson): string {
  const channels = s.channels === 1 ? "mono" : s.channels === 2 ? "stereo" : `${s.channels} channels`;
  return `${(s.sampleRate ?? 0) / 1000} kHz, ${s.bits} bit, ${channels}, peak ${s.peakDb?.toFixed(1)} dB, average ${s.rmsDb?.toFixed(1)} dB`;
}
