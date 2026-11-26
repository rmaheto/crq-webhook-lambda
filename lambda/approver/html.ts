import type { LambdaFunctionURLResult } from "aws-lambda";

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function page(statusCode: number, title: string, body: string): LambdaFunctionURLResult {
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
