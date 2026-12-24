import { Match, Template } from 'aws-cdk-lib/assertions';
import { GatewayStack } from '../lib/gateway-stack';
import { GATEWAY_LOG_GROUP_NAME } from '../lib/log-group-names';
import {
  FixtureStack,
  TEST_ENV,
  createTestApp,
  expectLambdaRuntime,
} from './helpers';

describe('GatewayStack', () => {
  const app = createTestApp();
  const fixture = new FixtureStack(app, 'Fixture');
  const stack = new GatewayStack(app, 'Gateway', {
    env: TEST_ENV,
    vpc: fixture.vpc,
    gatewayTaskSecurityGroup: fixture.gatewayTaskSecurityGroup,
    privateSubnets: fixture.vpc.privateSubnets,
    oidcIssuer: 'https://example.okta.com',
    oidcClientId: 'test-client-id',
    adminOktaGroupName: 'claude-gateway-admins',
    secrets: fixture.secrets,
    gatewayImageUri:
      '123456789012.dkr.ecr.us-east-2.amazonaws.com/gateway:test',
  });
  const template = Template.fromStack(stack);

  test('runs one Express Mode service on the private subnets', () => {
    template.resourceCountIs('AWS::ECS::ExpressGatewayService', 1);
    template.hasResourceProperties('AWS::ECS::ExpressGatewayService', {
      Cpu: '1024',
      Memory: '2048',
      HealthCheckPath: '/healthz',
      NetworkConfiguration: {
        Subnets: Match.arrayEquals([Match.anyValue(), Match.anyValue()]),
        SecurityGroups: Match.arrayEquals([Match.anyValue()]),
      },
    });
  });

  test('scales between one and two tasks on CPU', () => {
    template.hasResourceProperties('AWS::ECS::ExpressGatewayService', {
      ScalingTarget: {
        MinTaskCount: 1,
        MaxTaskCount: 2,
        AutoScalingMetric: 'AVERAGE_CPU',
        AutoScalingTargetValue: 60,
      },
    });
  });

  test('passes OIDC, admin group, and model catalog configuration to the container', () => {
    template.hasResourceProperties('AWS::ECS::ExpressGatewayService', {
      PrimaryContainer: Match.objectLike({
        Image: '123456789012.dkr.ecr.us-east-2.amazonaws.com/gateway:test',
        ContainerPort: 8080,
        Environment: Match.arrayWith([
          Match.objectLike({
            Name: 'OIDC_ISSUER',
            Value: 'https://example.okta.com',
          }),
          Match.objectLike({ Name: 'OIDC_CLIENT_ID', Value: 'test-client-id' }),
          Match.objectLike({
            Name: 'ADMIN_OKTA_GROUP_NAME',
            Value: 'claude-gateway-admins',
          }),
          Match.objectLike({
            Name: 'AVAILABLE_MODELS_RAW',
            Value: '[claude-opus-4-8, claude-sonnet-4-6, claude-haiku-4-5]',
          }),
        ]),
        Secrets: Match.arrayWith([
          Match.objectLike({ Name: 'OIDC_CLIENT_SECRET' }),
          Match.objectLike({ Name: 'GATEWAY_JWT_SECRET' }),
          Match.objectLike({ Name: 'GATEWAY_POSTGRES_URL' }),
          Match.objectLike({ Name: 'GATEWAY_ADMIN_WRITE_KEY' }),
        ]),
      }),
    });
  });

  test('grants the task role Bedrock invocation on US cross-region profiles', () => {
    // PLAN.md 0.14 replaces these with EU-only resources and explicit denies.
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Allow',
            Action: [
              'bedrock:InvokeModel',
              'bedrock:InvokeModelWithResponseStream',
            ],
            Resource: Match.arrayWith([
              Match.objectLike({
                'Fn::Join': Match.arrayEquals([
                  '',
                  Match.arrayWith([
                    Match.stringLikeRegexp('inference-profile/us.anthropic'),
                  ]),
                ]),
              }),
            ]),
          }),
        ]),
      },
    });
  });

  test('keeps gateway logs for two weeks', () => {
    // PLAN.md 0.12 raises this to 400 days with the audit KMS key.
    template.hasResourceProperties('AWS::Logs::LogGroup', {
      LogGroupName: GATEWAY_LOG_GROUP_NAME,
      RetentionInDays: 14,
    });
  });

  test('passes the Express endpoint URL through without adding another scheme', () => {
    const endpointAttribute = {
      'Fn::GetAtt': Match.arrayEquals([
        Match.stringLikeRegexp('GatewayService'),
        'Endpoint',
      ]),
    };
    template.hasResourceProperties('AWS::CloudFormation::CustomResource', {
      realPublicUrl: endpointAttribute,
    });
    template.hasOutput('GatewayEndpoint', { Value: endpointAttribute });
  });

  test('exports the gateway endpoint and service ARN', () => {
    template.hasOutput('GatewayEndpoint', {});
    template.hasOutput('GatewayServiceArn', {});
  });

  test('runs the URL fixer on Node.js 26', () => {
    expectLambdaRuntime(template, 'GatewayUrlFixerFunction');
  });
});
