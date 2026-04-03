type User = {
  id: number;
  username: string;
};

type Props = {
  users: User[];
};

export function UserList({ users }: Props) {
  return (
    <section className="panel user-list">
      <h3>Users</h3>
      <ul>
        {users.map((user) => (
          <li key={user.id}>{user.username}</li>
        ))}
      </ul>
    </section>
  );
}
