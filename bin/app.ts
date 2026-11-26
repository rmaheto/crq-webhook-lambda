#!/usr/bin/env node
import { App } from "aws-cdk-lib";
import { ApproverStack } from "../lib/approver-stack";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

const app = new App();

new ApproverStack(app, "S3PipelineApprover", {
  secretArn: required("APPROVER_SECRET_ARN"),
  senderEmail: required("APPROVER_SENDER_EMAIL"),
  approverEmail: required("APPROVER_EMAIL"),
  pipelineRoleArn: required("PIPELINE_ROLE_ARN"),
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION,
  },
});
