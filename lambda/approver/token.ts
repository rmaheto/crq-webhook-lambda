import { createHmac, timingSafeEqual } from "node:crypto";
import { getSecrets } from "./config";
import type { TokenPayload } from "./types";

export class LinkError extends Error {}

async function sign(body: string): Promise<Buffer> {
  const { signing_key } = await getSecrets();
  return createHmac("sha256", signing_key).update(body).digest();
}

export async function makeToken(payload: TokenPayload): Promise<string> {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${(await sign(body)).toString("base64url")}`;
}

export async function readToken(token: string): Promise<TokenPayload> {
  const [body, sig] = token.split(".");
  if (!body || !sig) throw new LinkError("Malformed link");
  const expected = await sign(body);
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(expected, given)) {
    throw new LinkError("Invalid link");
  }
  const payload = JSON.parse(Buffer.from(body, "base64url").toString()) as TokenPayload;
  if (payload.exp < Date.now() / 1000) throw new LinkError("Link expired");
  return payload;
}
