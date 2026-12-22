import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ApiError, deleteSample, type Filter, listSamples, type SampleJson, uploadSample, whenAnalysed } from "./api.ts";
import { KeyDialog } from "./KeyDialog.tsx";
import { Player } from "./player.ts";
import { SampleRow } from "./SampleRow.tsx";

const player = new Player();
const KEY = "loop-crate-key";

interface Upload {
  id: number;
  name: string;
  /** From 0 to 1, or null once it failed. */
  progress: number | null;
  message?: string;
}

export function App() {
  const [filter, setFilter] = useState<Filter>({ q: "", bpmMin: "", bpmMax: "" });
  const [samples, setSamples] = useState<SampleJson[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [selected, setSelected] = useState<string | null>(null);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [key, setKey] = useState(() => localStorage.getItem(KEY) ?? "");
  const [waitingForKey, setWaitingForKey] = useState<{ files: File[]; wrong: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  const playing = useSyncExternalStore(player.subscribe, player.snapshot);
  const picker = useRef<HTMLInputElement>(null);
  const search = useRef<HTMLInputElement>(null);

  // Loads the list again a moment after the last change to the filter.
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    const timer = setTimeout(async () => {
      setStatus("loading");
      try {
        const page = await listSamples(filter, null, abort.signal);
        setSamples(page.samples);
        setNext(page.next);
        setStatus("ready");
      } catch {
        if (!abort.signal.aborted) setStatus("failed");
      }
    }, filter.q || attempt === 0 ? 180 : 0);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [filter, attempt]);

  const showMore = async () => {
    if (!next) return;
    const page = await listSamples(filter, next).catch(() => null);
    if (!page) return setStatus("failed");
    setSamples((old) => [...old, ...page.samples]);
    setNext(page.next);
  };

  /** Puts a sample at the top, or updates it where it is. */
  const show = useCallback((sample: SampleJson) => {
    setSamples((old) => (old.some((s) => s.id === sample.id) ? old.map((s) => (s.id === sample.id ? sample : s)) : [sample, ...old]));
  }, []);

  // A sample may still be in the queue when the page opens. Follow those too.
  const followed = useRef(new Set<string>());
  useEffect(() => {
    for (const { id, status } of samples) {
      if (status !== "processing" || followed.current.has(id)) continue;
      followed.current.add(id);
      whenAnalysed(id).then(show, () => {}).finally(() => followed.current.delete(id));
    }
  }, [samples, show]);

  const upload = async (files: File[], withKey = key) => {
    if (files.length === 0) return;
    if (!withKey) return setWaitingForKey({ files, wrong: false });
    const refused: File[] = [];
    // One after the other: a home connection is the bottleneck, and progress bars that move are nicer to watch.
    for (const file of files) {
      const id = Math.random();
      const update = (change: Partial<Upload>) => setUploads((old) => old.map((u) => (u.id === id ? { ...u, ...change } : u)));
      const remove = () => setUploads((old) => old.filter((u) => u.id !== id));
      setUploads((old) => [...old, { id, name: file.name, progress: 0 }]);
      try {
        const { sample, duplicate } = await uploadSample(file, withKey, (progress) => update({ progress }));
        show(sample);
        setSelected(sample.id);
        if (duplicate) update({ progress: null, message: `Already here as “${sample.name}”.` });
        else remove();
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          remove();
          refused.push(file);
        } else update({ progress: null, message: (error as Error).message });
      }
    }
    if (refused.length > 0) setWaitingForKey({ files: refused, wrong: true });
  };

  const saveKey = (value: string) => {
    localStorage.setItem(KEY, value);
    setKey(value);
    const files = waitingForKey?.files ?? [];
    setWaitingForKey(null);
    void upload(files, value);
  };

  const remove = async (sample: SampleJson) => {
    if (!confirm(`Delete “${sample.name}”? This can't be undone.`)) return;
    try {
      await deleteSample(sample.id, key);
      if (playing.id === sample.id) player.stop();
      setSamples((old) => old.filter((s) => s.id !== sample.id));
    } catch (error) {
      alert((error as Error).message);
    }
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (event.metaKey || event.ctrlKey || event.altKey || target.closest("input, dialog")) return;
      const ready = samples.filter((s) => s.status === "ready");
      const at = ready.findIndex((s) => s.id === selected);
      const current = ready[at];
      if (event.key === " " && !target.closest("button")) {
        if (current ?? ready[0]) player.toggle((current ?? ready[0]) as SampleJson);
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const to = ready[event.key === "ArrowDown" ? Math.min(at + 1, ready.length - 1) : Math.max(at - 1, 0)];
        if (!to) return;
        setSelected(to.id);
        // The focus goes along. Left behind on the last button, it would make Space start that one again.
        const row = document.getElementById(to.id);
        row?.querySelector<HTMLElement>(".play")?.focus({ preventScroll: true });
        row?.scrollIntoView({ block: "nearest" });
        // Going through a crate means listening, not only looking.
        if (player.state.playing) void player.play(to);
      } else if (event.key === "l") player.setLoop(!player.state.loop);
      else if (event.key === "/") search.current?.focus();
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [samples, selected]);

  const filtered = filter.q !== "" || filter.bpmMin !== "" || filter.bpmMax !== "";
  return (
    <div
      className="page"
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node | null) && setDragging(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        void upload([...event.dataTransfer.files]);
      }}
    >
      <header>
        <h1>Loop Crate</h1>
        <div className="filters">
          <input
            ref={search}
            type="search"
            placeholder="Search"
            aria-label="Search by name"
            value={filter.q}
            onChange={(event) => setFilter({ ...filter, q: event.target.value })}
            onKeyDown={(event) => event.key === "Escape" && event.currentTarget.blur()}
          />
          <fieldset>
            <legend>BPM</legend>
            <input type="number" inputMode="decimal" min="1" aria-label="Lowest BPM" placeholder="from" value={filter.bpmMin} onChange={(event) => setFilter({ ...filter, bpmMin: event.target.value })} />
            <input type="number" inputMode="decimal" min="1" aria-label="Highest BPM" placeholder="to" value={filter.bpmMax} onChange={(event) => setFilter({ ...filter, bpmMax: event.target.value })} />
          </fieldset>
        </div>
        <button type="button" className={playing.loop ? "loop on" : "loop"} aria-pressed={playing.loop} onClick={() => player.setLoop(!playing.loop)}>
          Loop
        </button>
        <button type="button" className="primary" onClick={() => picker.current?.click()}>
          Upload
        </button>
        <input
          ref={picker}
          type="file"
          accept=".wav,audio/wav,audio/x-wav"
          multiple
          hidden
          onChange={(event) => {
            void upload([...(event.target.files ?? [])]);
            event.target.value = "";
          }}
        />
      </header>

      <main aria-busy={status === "loading"}>
        {uploads.map((u) => (
          <div key={u.id} className="upload" role="status">
            <span className="name">{u.name}</span>
            {u.progress === null ? <span className="note">{u.message}</span> : <progress value={u.progress} aria-label={`Uploading ${u.name}`} />}
            {u.progress === null && (
              <button type="button" className="quiet" onClick={() => setUploads((old) => old.filter((x) => x.id !== u.id))}>
                Dismiss
              </button>
            )}
          </div>
        ))}

        {status === "failed" && (
          <p className="message" role="alert">
            The library couldn't be loaded. <button type="button" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
          </p>
        )}
        {status === "ready" && samples.length === 0 && (
          <p className="message">{filtered ? "Nothing matches. Try a wider BPM range or fewer letters." : "The crate is empty. Drop some WAV files here."}</p>
        )}

        <ul className="samples">
          {samples.map((sample) => (
            <SampleRow
              key={sample.id}
              sample={sample}
              player={player}
              state={playing.id === sample.id ? playing : null}
              selected={selected === sample.id}
              onSelect={() => setSelected(sample.id)}
              onDelete={key ? () => remove(sample) : null}
            />
          ))}
        </ul>
        {next && (
          <button type="button" className="more" onClick={showMore}>
            Show more
          </button>
        )}
      </main>

      <footer>
        <kbd>Space</kbd> play <kbd>↑</kbd> <kbd>↓</kbd> next one <kbd>L</kbd> loop <kbd>/</kbd> search
      </footer>

      {dragging && <div className="drop">Drop WAV files to add them</div>}
      {waitingForKey && <KeyDialog wrong={waitingForKey.wrong} onSave={saveKey} onCancel={() => setWaitingForKey(null)} />}
    </div>
  );
}
