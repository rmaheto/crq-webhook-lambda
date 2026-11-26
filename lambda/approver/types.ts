export interface Secrets {
  github_token: string;
  signing_key: string;
}

export interface TokenPayload {
  o: string; // owner
  r: string; // repo
  id: string; // run id
  crq: string; // CRQ id
  exp: number; // unix seconds
}

export interface NotifyEvent {
  mode: "notify";
  run_url: string;
  crq_id?: string;
  summary?: string;
}

export interface PendingDeployment {
  environment: { id: number; name: string };
}

export type Action = "approve" | "reject";
