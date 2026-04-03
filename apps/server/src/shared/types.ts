export type UserRow = {
  id: number;
  username: string;
  password_hash: string;
  created_at: Date;
};

export type SessionRow = {
  id: number;
  user_id: number;
  token_hash: string;
  expires_at: Date;
};
