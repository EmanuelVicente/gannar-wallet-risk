import { execSync } from 'node:child_process';
import * as cdk from 'aws-cdk-lib';
import { GannarStack } from '../lib/gannar-stack';

const app = new cdk.App();
const ctx = (k: string) => app.node.tryGetContext(k) as string | undefined;

/**
 * Commit de git que se está desplegando. Se marca "-dirty" si hay cambios sin commitear, para que
 * /health nunca afirme que corre un commit que no coincide con el código real.
 * Se puede fijar a mano con `-c gitSha=...` (por ejemplo en una canalización sin repositorio).
 */
function gitSha(): string {
  const forced = ctx('gitSha');
  if (forced) return forced;
  try {
    const run = (cmd: string) => execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const sha = run('git rev-parse HEAD');
    return run('git status --porcelain') ? `${sha}-dirty` : sha;
  } catch {
    return 'unknown';
  }
}

new GannarStack(app, 'GannarWallet', {
  // Si no hay credenciales al sintetizar, la pila queda "agnóstica" de cuenta y región.
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    // La organización restringe us-east-1 y us-west-2 a servicios globales; las cargas corren en us-east-2.
    // Se ignora la región del perfil de AWS CLI a propósito. Para otra región: GANNAR_REGION=...
    region: process.env.GANNAR_REGION ?? 'us-east-2',
  },
  // Con dominio propio: ALB con HTTPS (ACM) y registro en Route 53.
  // Sin dominio: CloudFront entrega HTTPS en *.cloudfront.net y el ALB solo acepta su tráfico.
  domainName: ctx('domainName'),
  hostedZoneId: ctx('hostedZoneId'),
  hostedZoneName: ctx('hostedZoneName'),
  alarmEmail: ctx('alarmEmail'),
  apiDesiredCount: Number(ctx('apiDesiredCount') ?? 2),
  natGateways: Number(ctx('natGateways') ?? 1),
  snapshotOnDelete: ctx('snapshotOnDelete') === 'true',
  gitSha: gitSha(),
});
