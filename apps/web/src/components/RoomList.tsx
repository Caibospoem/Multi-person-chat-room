type Room = {
  slug: string;
  name: string;
  memberCount: number;
};

type Props = {
  currentRoom: string;
  rooms: Room[];
  onJoinRoom: (slug: string) => void;
};

export function RoomList({ currentRoom, rooms, onJoinRoom }: Props) {
  return (
    <section className="panel room-list">
      <h3>Rooms</h3>
      <ul>
        {rooms.map((room) => (
          <li key={room.slug}>
            <button
              className={room.slug === currentRoom ? "active" : ""}
              onClick={() => onJoinRoom(room.slug)}
            >
              {room.name} ({room.memberCount})
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
