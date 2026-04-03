import { useMemo, useState } from "react";

import { LoginPage } from "./pages/LoginPage";
import { ChatPage } from "./pages/ChatPage";

type User = {
  id: number;
  username: string;
};

const TOKEN_KEY = "chat_token";
const USER_KEY = "chat_user";

export function App() {
  const [token, setToken] = useState<string>(() => localStorage.getItem(TOKEN_KEY) ?? "");
  const [user, setUser] = useState<User | null>(() => {
    const raw = localStorage.getItem(USER_KEY);
    if (!raw) {
      return null;
    }

    try {
      return JSON.parse(raw) as User;
    } catch {
      return null;
    }
  });

  const authenticated = useMemo(() => Boolean(token && user), [token, user]);

  if (!authenticated || !user) {
    return (
      <LoginPage
        onLogin={(nextToken, nextUser) => {
          setToken(nextToken);
          setUser(nextUser);
          localStorage.setItem(TOKEN_KEY, nextToken);
          localStorage.setItem(USER_KEY, JSON.stringify(nextUser));
        }}
      />
    );
  }

  return (
    <ChatPage
      token={token}
      user={user}
      onLogout={() => {
        setToken("");
        setUser(null);
        localStorage.removeItem(TOKEN_KEY);
        localStorage.removeItem(USER_KEY);
      }}
    />
  );
}
