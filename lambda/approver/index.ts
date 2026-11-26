/**
 * Simulated Remedy CRQ approval for a GitHub Actions run paused on an
 * environment's required-reviewer gate.
 *
 * One function, two entry points:
 *
 * 1. Direct invoke from the workflow (aws lambda invoke):
 *      {"mode": "notify", "run_url": "...", "crq_id": "CRQ-SIM-123", "summary": "..."}
 *    -> emails the approver a signed "Review change" link via SES.
 *
 * 2. HTTP via Lambda Function URL (auth type NONE):
 *      GET  /?t=<token>  -> review page with Approve / Reject buttons
 *      POST /            -> form submit (t, action, comment) -> approve/reject the run
 *
 * GET only shows a page because mail scanners (Outlook Safe Links, Defender,
 * Gmail) prefetch links. If GET approved, a scanner could approve prod.
 *
 * Secrets Manager secret (JSON), ARN in SECRET_ARN:
 *   {"github_token": "<PAT of a required reviewer>", "signing_key": "<random hex>"}
 *
 * Env vars: SECRET_ARN, SENDER_EMAIL, APPROVER_EMAIL, LINK_TTL_HOURS (default 24),
 *           FUNCTION_URL (optional; looked up via GetFunctionUrlConfig when unset)
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { SESClient, SendEmailCommand } from "@aws-sdk/client-ses";
import { GetFunctionUrlConfigCommand, LambdaClient } from "@aws-sdk/client-lambda";
import type { Context, LambdaFunctionURLEvent, LambdaFunctionURLResult } from "aws-lambda";

const GITHUB_API = "https://api.github.com";
const RUN_URL_RE = /github\.com\/([^/]+)\/([^/]+)\/actions\/runs\/(\d+)/;

const sm = new SecretsManagerClient({});
const ses = new SESClient({});
const lambdaClient = new LambdaClient({});

interface Secrets {
  github_token: string;
  signing_key: string;
}

interface TokenPayload {
  o: string; // owner
  r: string; // repo
  id: string; // run id
  crq: string; // CRQ id
  exp: number; // unix seconds
}

interface NotifyEvent {
  mode: "notify";
  run_url: string;
  crq_id?: string;
  summary?: string;
}

interface PendingDeployment {
  environment: { id: number; name: string };
}

type Action = "approve" | "reject";

class LinkError extends Error {}

// ---------- cached lookups (reset on failure so a warm container can recover) ----------

let secretsPromise: Promise<Secrets> | undefined;
function getSecrets(): Promise<Secrets> {
  secretsPromise ??= sm
    .send(new GetSecretValueCommand({ SecretId: requiredEnv("SECRET_ARN") }))
    .then((r) => JSON.parse(r.SecretString ?? "{}") as Secrets)
    .catch((e) => {
      secretsPromise = undefined;
      throw e;
    });
  return secretsPromise;
}

let urlPromise: Promise<string> | undefined;
function getFunctionUrl(functionName: string): Promise<string> {
  urlPromise ??= (
    process.env.FUNCTION_URL
      ? Promise.resolve(process.env.FUNCTION_URL)
      : lambdaClient
          .send(new GetFunctionUrlConfigCommand({ FunctionName: functionName }))
          .then((r) => r.FunctionUrl!)
  ).catch((e) => {
    urlPromise = undefined;
    throw e;
  });
  return urlPromise;
}

function requiredEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing env var ${name}`);
  return v;
}

// ---------- signed tokens ----------

async function sign(body: string): Promise<Buffer> {
  const { signing_key } = await getSecrets();
  return createHmac("sha256", signing_key).update(body).digest();
}

async function makeToken(payload: TokenPayload): Promise<string> {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${(await sign(body)).toString("base64url")}`;
}

async function readToken(token: string): Promise<TokenPayload> {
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

// ---------- GitHub ----------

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
async function decide(p: TokenPayload, action: Action, comment: string): Promise<boolean> {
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

// ---------- notify (direct invoke from workflow) ----------

async function notify(event: NotifyEvent, context: Context) {
  const m = RUN_URL_RE.exec(event.run_url ?? "");
  if (!m) throw new Error("run_url must look like .../actions/runs/<id>");
  const [, owner, repo, runId] = m;
  const crqId = event.crq_id ?? `CRQ-SIM-${runId}`;
  const summary = event.summary ?? "Production change";
  const ttlHours = Number(process.env.LINK_TTL_HOURS ?? "24");

  const token = await makeToken({
    o: owner,
    r: repo,
    id: runId,
    crq: crqId,
    exp: Math.floor(Date.now() / 1000) + ttlHours * 3600,
  });
  const baseUrl = (await getFunctionUrl(context.functionName)).replace(/\/$/, "");
  const link = `${baseUrl}/?t=${encodeURIComponent(token)}`;

  const htmlBody = `
  <div style="font-family:Arial,sans-serif;max-width:560px">
    <h2 style="margin:0 0 8px">Change request ${esc(crqId)} needs approval</h2>
    <p>${esc(summary)}</p>
    <p><b>Repository:</b> ${esc(owner)}/${esc(repo)}<br>
       <b>Run:</b> <a href="${esc(event.run_url)}">${esc(runId)}</a></p>
    <p style="margin:24px 0">
      <a href="${esc(link)}"
         style="background:#1f6feb;color:#fff;padding:12px 20px;border-radius:6px;text-decoration:none">
        Review change
      </a>
    </p>
    <p style="color:#666;font-size:12px">Link expires in ${ttlHours} hours.</p>
  </div>`;

  await ses.send(
    new SendEmailCommand({
      Source: requiredEnv("SENDER_EMAIL"),
      Destination: { ToAddresses: [requiredEnv("APPROVER_EMAIL")] },
      Message: {
        Subject: { Data: `[Approval needed] ${crqId}: ${summary}` },
        Body: {
          Html: { Data: htmlBody },
          Text: { Data: `${crqId} needs approval.\nReview: ${link}\nRun: ${event.run_url}` },
        },
      },
    }),
  );
  return { crq_id: crqId, sent_to: process.env.APPROVER_EMAIL };
}

// ---------- HTTP (Function URL) ----------

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function page(statusCode: number, title: string, body: string): LambdaFunctionURLResult {
  return {
    statusCode,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
    body: `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>
 body{font-family:Arial,sans-serif;max-width:520px;margin:48px auto;padding:0 16px;color:#222}
 button{font-size:16px;padding:12px 22px;border:0;border-radius:6px;cursor:pointer;margin-right:8px;color:#fff}
 .ok{background:#1a7f37} .no{background:#cf222e}
 textarea{width:100%;height:70px;margin:8px 0 16px}
</style></head><body>${body}</body></html>`,
  };
}

async function http(event: LambdaFunctionURLEvent): Promise<LambdaFunctionURLResult> {
  const method = event.requestContext.http.method;

  if (method === "GET") {
    const token = event.queryStringParameters?.t ?? "";
    let p: TokenPayload;
    try {
      p = await readToken(token);
    } catch (e) {
      if (e instanceof LinkError) return page(403, "Invalid link", `<h2>${esc(e.message)}</h2>`);
      throw e;
    }
    const runUrl = `https://github.com/${p.o}/${p.r}/actions/runs/${p.id}`;
    return page(
      200,
      `Review ${p.crq}`,
      `<h2>${esc(p.crq)}</h2>
<p><b>Repo:</b> ${esc(p.o)}/${esc(p.r)}<br>
   <b>Run:</b> <a href="${esc(runUrl)}" target="_blank">${esc(p.id)}</a></p>
<form method="post">
  <input type="hidden" name="t" value="${esc(token)}">
  <label>Comment (optional)</label>
  <textarea name="comment"></textarea>
  <button class="ok" name="action" value="approve">Approve</button>
  <button class="no" name="action" value="reject">Reject</button>
</form>`,
    );
  }

  if (method === "POST") {
    const raw = event.isBase64Encoded
      ? Buffer.from(event.body ?? "", "base64").toString()
      : (event.body ?? "");
    const form = new URLSearchParams(raw);
    const action = form.get("action");
    if (action !== "approve" && action !== "reject") {
      return page(400, "Bad request", "<h2>Missing action</h2>");
    }
    let p: TokenPayload;
    try {
      p = await readToken(form.get("t") ?? "");
    } catch (e) {
      if (e instanceof LinkError) return page(403, "Invalid link", `<h2>${esc(e.message)}</h2>`);
      throw e;
    }

    const comment = form.get("comment") || `${p.crq} ${action}d via simulated CRQ email`;
    if (!(await decide(p, action, comment))) {
      return page(
        409,
        "Nothing to do",
        "<h2>This run isn't waiting for approval</h2><p>It was already decided, cancelled, or finished.</p>",
      );
    }
    const verb = action === "approve" ? "approved" : "rejected";
    return page(
      200,
      `${p.crq} ${verb}`,
      `<h2>${esc(p.crq)} ${verb}</h2><p>The pipeline has been notified.</p>`,
    );
  }

  return page(405, "Method not allowed", "<h2>Method not allowed</h2>");
}

// ---------- entry point ----------

function isUrlEvent(event: unknown): event is LambdaFunctionURLEvent {
  return typeof event === "object" && event !== null && "requestContext" in event &&
    typeof (event as LambdaFunctionURLEvent).requestContext?.http === "object";
}

export async function handler(event: LambdaFunctionURLEvent | NotifyEvent, context: Context) {
  if (isUrlEvent(event)) return http(event);
  if ((event as NotifyEvent).mode === "notify") return notify(event as NotifyEvent, context);
  throw new Error("Unknown invocation");
}
