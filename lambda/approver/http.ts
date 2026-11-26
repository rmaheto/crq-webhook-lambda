import type { LambdaFunctionURLEvent, LambdaFunctionURLResult } from "aws-lambda";
import { decide } from "./github";
import { esc, page } from "./html";
import { LinkError, readToken } from "./token";
import type { TokenPayload } from "./types";

export async function http(event: LambdaFunctionURLEvent): Promise<LambdaFunctionURLResult> {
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
