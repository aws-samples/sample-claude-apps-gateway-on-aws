import * as cdk from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import { Construct } from 'constructs';

export interface KeysStackProps extends cdk.StackProps {
  /**
   * Names of the log groups that may use the audit key through CloudWatch
   * Logs.
   *
   * CloudWatch Logs encrypts a log group with the KMS key set on that log
   * group, and proves which log group it is acting for by putting the log
   * group ARN in the `aws:logs:arn` encryption context. Scoping the audit
   * key's CloudWatch Logs grant to these ARNs means the key cannot be used
   * to encrypt an unrelated log group in the account. The names come from
   * `log-group-names.ts`, which is also used by the stacks that create the
   * log groups, so the key policy and the log groups cannot drift apart.
   *
   * 0.12 attaches this key to the gateway and console log groups. 0.6c and
   * C6 add the S2S tunnel and OTEL log groups and must extend this list.
   */
  readonly auditLogGroupNames: string[];
}

/**
 * Customer-managed KMS keys for the regulated deployment (PLAN.md 0.3).
 *
 * Three separate keys keep the blast radius of a grant small:
 *
 * - `platform` encrypts stateful platform data: Aurora, Secrets Manager and
 *   ECR. Service roles receive decrypt through IAM policies.
 * - `audit` encrypts the gateway, console, VPN tunnel and OTEL log groups,
 *   and CloudTrail if this deployment creates one. Its CloudWatch Logs
 *   grant is limited to the intended log-group ARNs.
 * - `prompt-data` encrypts Bedrock invocation logs only. Those logs contain
 *   full prompts, so the key is separate from the audit key and the only
 *   service principal allowed to use it is Bedrock. C15 adds the
 *   break-glass investigator role's IAM grant.
 *
 * Every key delegates administration to the account root, which is the
 * standard KMS model: the key policy enables IAM policies in the account,
 * and the IAM policies decide which role can use the key. The account root
 * statement is also what lets the later plan steps grant usage to their
 * service and investigator roles without editing this stack. In
 * particular, no gateway or admin-console role is granted decrypt on
 * `prompt-data` here, and none should be added later.
 *
 * All keys have automatic rotation enabled and are retained on stack
 * deletion. These keys are long-lived encryption boundaries: losing one
 * makes every encrypted log, secret and database snapshot unreadable, so
 * `cdk destroy` must never delete them.
 */
export class KeysStack extends cdk.Stack {
  public readonly platformKey: kms.Key;
  public readonly auditKey: kms.Key;
  public readonly promptDataKey: kms.Key;

  constructor(scope: Construct, id: string, props: KeysStackProps) {
    super(scope, id, props);

    const rootAdministration = new iam.PolicyStatement({
      sid: 'EnableAccountRootAdministration',
      effect: iam.Effect.ALLOW,
      principals: [new iam.AccountRootPrincipal()],
      actions: ['kms:*'],
      resources: ['*'],
    });

    this.platformKey = new kms.Key(this, 'PlatformKey', {
      description:
        'Claude gateway platform data: Aurora, Secrets Manager and ECR (PLAN 0.3)',
      enableKeyRotation: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      policy: new iam.PolicyDocument({
        statements: [rootAdministration],
      }),
    });

    const auditLogGroupArns = props.auditLogGroupNames.map((name) =>
      this.formatArn({
        service: 'logs',
        resource: 'log-group',
        resourceName: name,
        arnFormat: cdk.ArnFormat.COLON_RESOURCE_NAME,
      }),
    );

    // CloudWatch Logs requires Encrypt*, Decrypt*, ReEncrypt*,
    // GenerateDataKey* and Describe* to use a customer-managed key. The
    // encryption-context condition is the part that limits the grant to
    // the intended log groups: Logs presents the log group ARN as the
    // `aws:logs:arn` context for every KMS call.
    const cloudWatchLogsUse = new iam.PolicyStatement({
      sid: 'AllowCloudWatchLogsUseForGatewayLogGroups',
      effect: iam.Effect.ALLOW,
      principals: [
        new iam.ServicePrincipal(`logs.${this.region}.amazonaws.com`),
      ],
      actions: [
        'kms:Encrypt*',
        'kms:Decrypt*',
        'kms:ReEncrypt*',
        'kms:GenerateDataKey*',
        'kms:Describe*',
      ],
      resources: ['*'],
      conditions: {
        ArnLike: {
          'kms:EncryptionContext:aws:logs:arn': auditLogGroupArns,
        },
      },
    });

    this.auditKey = new kms.Key(this, 'AuditKey', {
      description:
        'Claude gateway audit logs: gateway, console, VPN tunnel and OTEL log groups (PLAN 0.3)',
      enableKeyRotation: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      policy: new iam.PolicyDocument({
        statements: [rootAdministration, cloudWatchLogsUse],
      }),
    });

    // Bedrock writes invocation logs (full prompts) to the S3 bucket
    // created in C13. It needs to generate a data key on write and decrypt
    // on the S3 read path. C13 adds the bucket policy that allows only
    // Bedrock, with SourceAccount/SourceArn conditions; this key policy
    // keeps the key side of that boundary.
    const bedrockInvocationLogDelivery = new iam.PolicyStatement({
      sid: 'AllowBedrockInvocationLogDelivery',
      effect: iam.Effect.ALLOW,
      principals: [new iam.ServicePrincipal('bedrock.amazonaws.com')],
      actions: [
        'kms:Encrypt',
        'kms:Decrypt',
        'kms:ReEncrypt*',
        'kms:GenerateDataKey*',
        'kms:DescribeKey',
        'kms:CreateGrant',
      ],
      resources: ['*'],
      conditions: {
        StringEquals: {
          'aws:SourceAccount': this.account,
        },
      },
    });

    this.promptDataKey = new kms.Key(this, 'PromptDataKey', {
      description:
        'Claude gateway Bedrock invocation logs (full prompts); investigator-only decrypt (PLAN 0.3, Q4)',
      enableKeyRotation: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      policy: new iam.PolicyDocument({
        statements: [rootAdministration, bedrockInvocationLogDelivery],
      }),
    });

    new cdk.CfnOutput(this, 'PlatformKeyArn', {
      value: this.platformKey.keyArn,
      description:
        'CMK for Aurora, Secrets Manager and ECR. Attached to those services by later plan steps.',
    });
    new cdk.CfnOutput(this, 'AuditKeyArn', {
      value: this.auditKey.keyArn,
      description:
        'CMK for gateway, console, VPN tunnel and OTEL log groups, and CloudTrail when created here.',
    });
    new cdk.CfnOutput(this, 'PromptDataKeyArn', {
      value: this.promptDataKey.keyArn,
      description:
        'CMK for Bedrock invocation logs. Decrypt is restricted to the investigator role.',
    });
  }
}
