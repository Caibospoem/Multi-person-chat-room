type ChatLine = {
  id: string;
  text: string;
  ts: string;
  meta: string;
};

type Props = {
  lines: ChatLine[];
};

export function MessageList({ lines }: Props) {
  return (
    <section className="panel message-list">
      <h3>Messages</h3>
      <div className="messages">
        {lines.map((line) => (
          <article key={line.id} className="line">
            <div className="meta">{line.meta}</div>
            <div className="text">{line.text}</div>
            <div className="time">{new Date(line.ts).toLocaleTimeString()}</div>
          </article>
        ))}
      </div>
    </section>
  );
}
