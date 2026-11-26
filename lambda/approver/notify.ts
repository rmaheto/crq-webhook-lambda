import { SESClient, SendEmailCommand } from "@aws-sdk/client-ses";
import type { Context } from "aws-lambda";
import { getFunctionUrl, requiredEnv } from "./config";
import { esc } from "./html";
import { makeToken } from "./token";
import type { NotifyEvent } from "./types";

const RUN_URL_RE = /github\.com\/([^/]+)\/([^/]+)\/actions\/runs\/(\d+)/;

const ses = new SESClient({});

export async function notify(event: NotifyEvent, context: Context) {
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
