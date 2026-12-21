import { Match, Template } from 'aws-cdk-lib/assertions';
import { BuildMachineStack } from '../lib/build-machine-stack';
import {
  FixtureStack,
  TEST_ENV,
  createTestApp,
  expectLambdaRuntime,
} from './helpers';

describe('BuildMachineStack', () => {
  const app = createTestApp();
  const fixture = new FixtureStack(app, 'Fixture');
  const stack = new BuildMachineStack(app, 'BuildMachine', {
    env: TEST_ENV,
    vpc: fixture.vpc,
  });
  const template = Template.fromStack(stack);

  test('creates one x86_64 build instance using the AL2023 SSM parameter', () => {
    template.resourceCountIs('AWS::EC2::Instance', 1);
    template.hasResourceProperties('AWS::EC2::Instance', {
      InstanceType: 't3.small',
      ImageId: {
        Ref: Match.stringLikeRegexp(
          '^SsmParameterValueawsserviceamiamazonlinuxlatestal2023amikerneldefaultx8664',
        ),
      },
    });
  });

  test('requires IMDSv2 through the instance launch template', () => {
    template.hasResourceProperties('AWS::EC2::LaunchTemplate', {
      LaunchTemplateData: {
        MetadataOptions: {
          HttpTokens: 'required',
        },
      },
    });
  });

  test('creates ECR repositories for both images with scan-on-push', () => {
    template.resourceCountIs('AWS::ECR::Repository', 2);
    template.hasResourceProperties('AWS::ECR::Repository', {
      ImageScanningConfiguration: {
        ScanOnPush: true,
      },
    });
  });

  test('creates the image-builder Lambda and custom resource', () => {
    template.resourceCountIs('AWS::Lambda::Function', 2);
    template.resourceCountIs('AWS::CloudFormation::CustomResource', 1);
  });

  test('runs the image builder on Node.js 26', () => {
    expectLambdaRuntime(template, 'ImageBuilderFunction');
  });

  test('uses a source-addressed gateway image tag', () => {
    template.hasResourceProperties('AWS::CloudFormation::CustomResource', {
      gatewayImageTag: Match.stringLikeRegexp('^gateway-[a-f0-9]{64}$'),
    });
  });
});
