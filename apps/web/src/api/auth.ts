const API_BASE = import.meta.env.VITE_API_BASE ?? "http://localhost:8080";

export type LoginResult = {
  token: string;
  user: {
    id: number;
    username: string;
  };
};

export async function login(username: string, password: string): Promise<LoginResult> {
  const response = await fetch(`${API_BASE}/api/auth/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ username, password }),
  });

  const body = (await response.json()) as LoginResult | { error: string };

  if (!response.ok) {
    throw new Error("error" in body ? body.error : "login failed");
  }

  return body as LoginResult;
}
