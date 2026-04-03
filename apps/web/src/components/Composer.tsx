import { FormEvent, useMemo, useState } from "react";

type Props = {
  onSendRoom: (text: string) => void;
  onSendPrivate: (target: string, text: string) => void;
};

export function Composer({ onSendRoom, onSendPrivate }: Props) {
  const [target, setTarget] = useState("");
  const [text, setText] = useState("");

  const mode = useMemo(() => (target.trim() ? "private" : "room"), [target]);

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    const cleaned = text.trim();
    if (!cleaned) {
      return;
    }

    if (mode === "private") {
      onSendPrivate(target.trim(), cleaned);
    } else {
      onSendRoom(cleaned);
    }

    setText("");
  }

  return (
    <form className="composer" onSubmit={onSubmit}>
      <input
        className="target"
        placeholder="PM target (optional)"
        value={target}
        onChange={(event) => setTarget(event.target.value)}
      />
      <input
        className="message"
        placeholder={mode === "private" ? "Private message" : "Message"}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <button type="submit">Send</button>
    </form>
  );
}
