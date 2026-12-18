import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

export type Role = "viewer" | "operator";

export interface SessionUser {
  username: string;
  role: Role;
}

const TOKEN_TTL_SECONDS = 8 * 60 * 60;

export const hashPassword = (password: string) => bcrypt.hash(password, 12);
export const verifyPassword = (password: string, hash: string) => bcrypt.compare(password, hash);

export function signSession(user: SessionUser, secret: string): string {
  return jwt.sign({ sub: user.username, role: user.role }, secret, {
    algorithm: "HS256",
    expiresIn: TOKEN_TTL_SECONDS,
  });
}

export function verifySession(token: string, secret: string): SessionUser | null {
  try {
    const payload = jwt.verify(token, secret, { algorithms: ["HS256"] }) as jwt.JwtPayload;
    if (typeof payload.sub !== "string" || (payload.role !== "viewer" && payload.role !== "operator")) {
      return null;
    }
    return { username: payload.sub, role: payload.role };
  } catch {
    return null;
  }
}

export const SESSION_COOKIE = "session";
export const SESSION_MAX_AGE_MS = TOKEN_TTL_SECONDS * 1000;
