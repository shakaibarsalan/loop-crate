import { useEffect, useRef, useState } from "react";

interface Props {
  wrong: boolean;
  onSave: (key: string) => void;
  onCancel: () => void;
}

export function KeyDialog({ wrong, onSave, onCancel }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState("");
  useEffect(() => dialog.current?.showModal(), []);

  return (
    <dialog ref={dialog} onClose={onCancel}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (value.trim()) onSave(value.trim());
        }}
      >
        <h2>{wrong ? "That key was refused" : "Upload key"}</h2>
        <p>Anyone can listen. Adding and deleting samples needs the key this library was set up with.</p>
        <input type="password" autoComplete="off" aria-label="Upload key" value={value} onChange={(event) => setValue(event.target.value)} />
        <div className="actions">
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!value.trim()}>
            Save and upload
          </button>
        </div>
      </form>
    </dialog>
  );
}
