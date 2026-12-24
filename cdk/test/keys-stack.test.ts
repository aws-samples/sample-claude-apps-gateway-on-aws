import { Template } from 'aws-cdk-lib/assertions';
import * as cdk from 'aws-cdk-lib';
import { KeysStack } from '../lib/keys-stack';
import {
  ADMIN_CONSOLE_LOG_GROUP_NAME,
  GATEWAY_LOG_GROUP_NAME,
} from '../lib/log-group-names';
import { TEST_ENV, createTestApp } from './helpers';

const AUDIT_LOG_GROUP_NAMES = [
  GATEWAY_LOG_GROUP_NAME,
  ADMIN_CONSOLE_LOG_GROUP_NAME,
];

describe('KeysStack', () => {
  const app = createTestApp();
  const stack = new KeysStack(app, 'Keys', {
    env: TEST_ENV,
    auditLogGroupNames: AUDIT_LOG_GROUP_NAMES,
  });
  const template = Template.fromStack(stack);
  const keys = template.findResources('AWS::KMS::Key');

  function keyWithDescription(fragment: string): any {
    const match = Object.values(keys).find((key) =>
      (key.Properties.Description as string).includes(fragment),
    );
    expect(match).toBeDefined();
    return match;
  }

  function statementsFor(key: any): any[] {
    return key.Properties.KeyPolicy.Statement;
  }

  function actionsOf(statement: any): string[] {
    return Array.isArray(statement.Action)
      ? statement.Action
      : [statement.Action];
  }

  test('creates three customer-managed keys with rotation and RETAIN', () => {
    expect(Object.keys(keys)).toHaveLength(3);
    for (const key of Object.values(keys)) {
      expect(key.Properties.EnableKeyRotation).toBe(true);
      expect(key.DeletionPolicy).toBe('Retain');
      expect(key.UpdateReplacePolicy).toBe('Retain');
    }
  });

  test('scopes CloudWatch Logs use of the audit key to the intended log groups', () => {
    const audit = keyWithDescription('audit logs');
    const logsStatement = statementsFor(audit).find(
      (statement) =>
        statement.Sid === 'AllowCloudWatchLogsUseForGatewayLogGroups',
    );
    expect(logsStatement).toBeDefined();
    expect(logsStatement.Principal).toEqual({
      Service: `logs.${TEST_ENV.region}.amazonaws.com`,
    });
    expect(actionsOf(logsStatement).sort()).toEqual(
      [
        'kms:Encrypt*',
        'kms:Decrypt*',
        'kms:ReEncrypt*',
        'kms:GenerateDataKey*',
        'kms:Describe*',
      ].sort(),
    );

    const expectedLogGroupArns = AUDIT_LOG_GROUP_NAMES.map((name) =>
      stack.formatArn({
        service: 'logs',
        resource: 'log-group',
        resourceName: name,
        arnFormat: cdk.ArnFormat.COLON_RESOURCE_NAME,
      }),
    );
    expect(
      logsStatement.Condition.ArnLike['kms:EncryptionContext:aws:logs:arn'],
    ).toEqual(stack.resolve(expectedLogGroupArns));
  });

  test('does not grant prompt-data decrypt to the gateway or console roles', () => {
    const promptData = keyWithDescription('Bedrock invocation logs');
    const decryptStatements = statementsFor(promptData).filter((statement) =>
      actionsOf(statement).some(
        (action) =>
          action === 'kms:*' ||
          action === 'kms:Decrypt' ||
          action === 'kms:Decrypt*',
      ),
    );

    // Only the account-root delegation and Bedrock's delivery statement
    // may carry decrypt. Any additional statement with decrypt would be a
    // new reader of full prompt data and must be reviewed in C13-C16.
    expect(decryptStatements).toHaveLength(2);
    for (const statement of decryptStatements) {
      expect(statement.Effect).toBe('Allow');
      if (statement.Principal.Service) {
        expect(statement.Principal.Service).toBe('bedrock.amazonaws.com');
      } else {
        expect(JSON.stringify(statement.Principal.AWS)).toContain(
          `:iam::${TEST_ENV.account}:root`,
        );
      }
    }

    const policyJson = JSON.stringify(promptData.Properties.KeyPolicy);
    expect(policyJson).not.toMatch(/GatewayTaskRole|AdminConsoleTaskRole/);
    expect(policyJson).not.toContain('"Principal":"*"');
  });

  test('exposes the key ARNs as stack outputs', () => {
    template.hasOutput('PlatformKeyArn', {});
    template.hasOutput('AuditKeyArn', {});
    template.hasOutput('PromptDataKeyArn', {});
  });
});
