import { Match, Template } from 'aws-cdk-lib/assertions';
import { AdminConsoleStack } from '../lib/admin-console-stack';
import { ADMIN_CONSOLE_LOG_GROUP_NAME } from '../lib/log-group-names';
import {
  FixtureStack,
  TEST_ENV,
  createTestApp,
  expectLambdaRuntime,
} from './helpers';

describe('AdminConsoleStack', () => {
  const app = createTestApp();
  const fixture = new FixtureStack(app, 'Fixture');
  const stack = new AdminConsoleStack(app, 'AdminConsole', {
    env: TEST_ENV,
    vpc: fixture.vpc,
    adminConsoleSecurityGroup: fixture.adminConsoleSecurityGroup,
    publicSubnets: fixture.vpc.publicSubnets,
    gatewayServiceArn:
      'arn:aws:ecs:us-east-2:123456789012:express-gateway-service/gateway/abcdef',
    gatewayEndpoint: 'https://gateway.example.com',
    gatewayTaskRoleArn: 'arn:aws:iam::123456789012:role/gateway-task',
    gatewayExecutionRoleArn: 'arn:aws:iam::123456789012:role/gateway-execution',
    gatewayTaskDefinitionFamily: 'default-gateway',
    sessionSecret: fixture.consoleSessionSecret,
    adminConsoleImageUri:
      '123456789012.dkr.ecr.us-east-2.amazonaws.com/admin-console:test',
  });
  const template = Template.fromStack(stack);

  test('runs one Express Mode service on the public subnets', () => {
    // PLAN.md 0.4 moves the console to private subnets.
    template.resourceCountIs('AWS::ECS::ExpressGatewayService', 1);
    template.hasResourceProperties('AWS::ECS::ExpressGatewayService', {
      HealthCheckPath: '/healthz',
      NetworkConfiguration: {
        Subnets: Match.arrayEquals([Match.anyValue(), Match.anyValue()]),
      },
    });
  });

  test('passes the gateway endpoint and session secret to the container', () => {
    template.hasResourceProperties('AWS::ECS::ExpressGatewayService', {
      PrimaryContainer: Match.objectLike({
        Image:
          '123456789012.dkr.ecr.us-east-2.amazonaws.com/admin-console:test',
        ContainerPort: 8080,
        Environment: Match.arrayWith([
          Match.objectLike({
            Name: 'GATEWAY_BASE_URL',
            Value: 'https://gateway.example.com',
          }),
          Match.objectLike({
            Name: 'GATEWAY_SERVICE_ARN',
            Value:
              'arn:aws:ecs:us-east-2:123456789012:express-gateway-service/gateway/abcdef',
          }),
        ]),
        Secrets: Match.arrayWith([
          Match.objectLike({ Name: 'SESSION_SECRET_KEY' }),
        ]),
      }),
    });
  });

  test('lets the console manage the gateway model catalog', () => {
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Allow',
            Action: [
              'ecs:UpdateExpressGatewayService',
              'ecs:DescribeExpressGatewayService',
            ],
          }),
          Match.objectLike({
            Effect: 'Allow',
            Action: 'bedrock:ListFoundationModels',
          }),
        ]),
      },
    });
  });

  test('keeps console logs for two weeks', () => {
    // PLAN.md 0.12 raises this to 400 days with the audit KMS key.
    template.hasResourceProperties('AWS::Logs::LogGroup', {
      LogGroupName: ADMIN_CONSOLE_LOG_GROUP_NAME,
      RetentionInDays: 14,
    });
  });

  test('passes Express endpoint URLs through without adding another scheme', () => {
    const endpointAttribute = {
      'Fn::GetAtt': Match.arrayEquals([
        Match.stringLikeRegexp('AdminConsoleService'),
        'Endpoint',
      ]),
    };
    template.hasResourceProperties('AWS::CloudFormation::CustomResource', {
      realPublicUrl: endpointAttribute,
    });
    template.hasOutput('AdminConsoleEndpoint', { Value: endpointAttribute });
  });

  test('exports the console endpoint', () => {
    template.hasOutput('AdminConsoleEndpoint', {});
  });

  test('runs the URL fixer on Node.js 26', () => {
    expectLambdaRuntime(template, 'AdminConsoleUrlFixerFunction');
  });
});
