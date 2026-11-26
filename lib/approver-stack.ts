import * as path from "node:path";
import { CfnOutput, Duration, Stack, type StackProps } from "aws-cdk-lib";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import { NodejsFunction, OutputFormat } from "aws-cdk-lib/aws-lambda-nodejs";
import * as logs from "aws-cdk-lib/aws-logs";
import * as secretsmanager from "aws-cdk-lib/aws-secretsmanager";
import type { Construct } from "constructs";

export const FUNCTION_NAME = "s3-pipeline-approver";

export interface ApproverStackProps extends StackProps {
  /** Secrets Manager ARN holding {"github_token", "signing_key"} */
  secretArn: string;
  /** SES-verified sender address */
  senderEmail: string;
  /** Who receives the approval email */
  approverEmail: string;
  /** OIDC role the S3 pipeline uses; allowed to send the "notify" invoke */
  pipelineRoleArn: string;
  /**
   * SES configuration set applied to sends, either passed explicitly or set as
   * the sender identity's default. SES authorizes ses:SendEmail against it too.
   */
  sesConfigurationSet?: string;
}

export class ApproverStack extends Stack {
  constructor(scope: Construct, id: string, props: ApproverStackProps) {
    super(scope, id, props);

    const secret = secretsmanager.Secret.fromSecretCompleteArn(this, "ApproverSecret", props.secretArn);

    const fn = new NodejsFunction(this, "ApproverFunction", {
      functionName: FUNCTION_NAME,
      entry: path.join(__dirname, "../lambda/approver/index.ts"),
      handler: "handler",
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      timeout: Duration.seconds(15),
      memorySize: 256,
      environment: {
        SECRET_ARN: props.secretArn,
        SENDER_EMAIL: props.senderEmail,
        APPROVER_EMAIL: props.approverEmail,
        LINK_TTL_HOURS: "24",
        NODE_OPTIONS: "--enable-source-maps",
      },
      bundling: {
        format: OutputFormat.CJS,
        target: "node22",
        minify: true,
        sourceMap: true,
        // @aws-sdk/* v3 ships with the Node 22 runtime, so it's left out of the bundle
      },
      logGroup: new logs.LogGroup(this, "ApproverLogs", {
        logGroupName: `/aws/lambda/${FUNCTION_NAME}`,
        retention: logs.RetentionDays.ONE_MONTH,
      }),
    });

    // Read the GitHub token + signing key
    secret.grantRead(fn);

    // Send the approval email. SES checks ses:SendEmail against every resource
    // the send touches: the sender identity, the configuration set (including
    // an identity's default set), and, while the account is in the SES
    // sandbox, the recipient identity.
    const sesIdentityArn = (email: string) =>
      this.formatArn({ service: "ses", resource: "identity", resourceName: email });
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["ses:SendEmail"],
        resources: [
          ...new Set([sesIdentityArn(props.senderEmail), sesIdentityArn(props.approverEmail)]),
          ...(props.sesConfigurationSet
            ? [
                this.formatArn({
                  service: "ses",
                  resource: "configuration-set",
                  resourceName: props.sesConfigurationSet,
                }),
              ]
            : []),
        ],
      }),
    );

    // Look up its own Function URL at runtime. The ARN is built from the fixed
    // name so the role policy doesn't depend on the function (avoids a cycle).
    fn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["lambda:GetFunctionUrlConfig"],
        resources: [`arn:${this.partition}:lambda:${this.region}:${this.account}:function:${FUNCTION_NAME}`],
      }),
    );

    // Public Function URL. Every request still needs a valid HMAC-signed token.
    // CDK adds both lambda:InvokeFunctionUrl and lambda:InvokeFunction
    // (restricted to URL calls), which NONE-auth URLs need since Oct 2025.
    const url = fn.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.NONE });

    // Let the S3 pipeline's OIDC role send the "notify" invoke
    fn.addPermission("PipelineInvoke", {
      principal: new iam.ArnPrincipal(props.pipelineRoleArn),
      action: "lambda:InvokeFunction",
    });

    new CfnOutput(this, "FunctionName", { value: fn.functionName });
    new CfnOutput(this, "FunctionUrl", { value: url.url });
  }
}
