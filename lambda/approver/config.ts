import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { GetFunctionUrlConfigCommand, LambdaClient } from "@aws-sdk/client-lambda";
import type { Secrets } from "./types";

const sm = new SecretsManagerClient({});
const lambdaClient = new LambdaClient({});

export function requiredEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing env var ${name}`);
  return v;
}

// Cached lookups, reset on failure so a warm container can recover.

let secretsPromise: Promise<Secrets> | undefined;
export function getSecrets(): Promise<Secrets> {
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
export function getFunctionUrl(functionName: string): Promise<string> {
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
