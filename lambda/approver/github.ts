import { getSecrets } from "./config";
import type { Action, PendingDeployment, TokenPayload } from "./types";

const GITHUB_API = "https://api.github.com";

async function gh<T>(method: string, path: string, body?: unknown): Promise<T> {
  const { github_token } = await getSecrets();
  const res = await fetch(`${GITHUB_API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${github_token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
      "User-Agent": "s3-pipeline-approver",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`GitHub ${method} ${path} -> ${res.status}: ${text}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

/** Returns false when the run isn't waiting (already decided, cancelled, finished). */
export async function decide(p: TokenPayload, action: Action, comment: string): Promise<boolean> {
  const path = `/repos/${p.o}/${p.r}/actions/runs/${p.id}/pending_deployments`;
  const pending = (await gh<PendingDeployment[]>("GET", path)) ?? [];
  if (pending.length === 0) return false;
  await gh("POST", path, {
    environment_ids: pending.map((d) => d.environment.id),
    state: action === "approve" ? "approved" : "rejected",
    comment,
  });
  return true;
}
