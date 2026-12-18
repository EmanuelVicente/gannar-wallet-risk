import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as cw from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecr from 'aws-cdk-lib/aws-ecr-assets';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as targets from 'aws-cdk-lib/aws-route53-targets';
import * as secrets from 'aws-cdk-lib/aws-secretsmanager';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subs from 'aws-cdk-lib/aws-sns-subscriptions';

export interface GannarStackProps extends cdk.StackProps {
  domainName?: string;
  hostedZoneId?: string;
  hostedZoneName?: string;
  alarmEmail?: string;
  /** Tareas de la API. Mínimo 2 para sobrevivir a la caída de una instancia o de una zona. */
  apiDesiredCount: number;
  /** 1 es más barato; 2 evita que una caída de zona deje a las tareas sin salida a internet. */
  natGateways: number;
  /** Si es true, al borrar la pila se guarda un snapshot final de la base. */
  snapshotOnDelete?: boolean;
  /** Commit de git desplegado; la API lo expone en /health. */
  gitSha: string;
}

/**
 * Producción de la billetera:
 *
 *   Internet -> [CloudFront opcional] -> ALB (2 zonas) --/api/*, /wallet/*--> ECS Fargate "api" (2..6 tareas)
 *                                                    \--/*-----------------> ECS Fargate "web" (2 tareas)
 *   api -> RDS PostgreSQL 16 Multi-AZ (subredes aisladas, sin ruta a internet)
 *
 * La API es "stateless": todo el estado está en Postgres. Por eso se puede perder una tarea, una zona
 * o desplegar versiones nuevas sin cortar el servicio.
 */
export class GannarStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: GannarStackProps) {
    super(scope, id, props);

    const repoRoot = path.resolve(__dirname, '../../..');
    const useDomain = Boolean(props.domainName && props.hostedZoneId && props.hostedZoneName);

    // ------------------------------------------------------------------ red
    const vpc = new ec2.Vpc(this, 'Vpc', {
      maxAzs: 2,
      natGateways: props.natGateways,
      subnetConfiguration: [
        { name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        { name: 'app', subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 24 },
        { name: 'data', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
    });

    // ------------------------------------------------------------------ base de datos
    // Multi-AZ: réplica síncrona en otra zona con conmutación automática (~60-120 s).
    // No se usa RDS Proxy: 6 tareas x 20 conexiones = 120, muy por debajo del máximo de la instancia,
    // y la API usa LISTEN/NOTIFY y bloqueos de sesión, que obligan a fijar la conexión (pinning).
    const dbParams = new rds.ParameterGroup(this, 'DbParams', {
      engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.VER_16 }),
      parameters: {
        // Consultas lentas al log: sirve para explicar dónde se va el tiempo.
        log_min_duration_statement: '250',
        // Una transacción abierta y olvidada retiene bloqueos de jugador: se corta a los 15 s.
        idle_in_transaction_session_timeout: '15000',
      },
    });

    const db = new rds.DatabaseInstance(this, 'Db', {
      engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.VER_16 }),
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.MEDIUM),
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      multiAz: true,
      allocatedStorage: 50,
      maxAllocatedStorage: 200,
      storageType: rds.StorageType.GP3,
      storageEncrypted: true,
      databaseName: 'gannar',
      credentials: rds.Credentials.fromGeneratedSecret('gannar'),
      parameterGroup: dbParams,
      backupRetention: cdk.Duration.days(7),
      enablePerformanceInsights: true,
      cloudwatchLogsExports: ['postgresql'],
      cloudwatchLogsRetention: logs.RetentionDays.TWO_WEEKS,
      autoMinorVersionUpgrade: true,
      // Prueba técnica: `cdk destroy` limpia todo, sin snapshots que sigan cobrando. En producción real:
      //   cdk deploy -c snapshotOnDelete=true   (y activar deletionProtection)
      deletionProtection: false,
      removalPolicy: props.snapshotOnDelete ? cdk.RemovalPolicy.SNAPSHOT : cdk.RemovalPolicy.DESTROY,
      deleteAutomatedBackups: !props.snapshotOnDelete,
    });

    // ------------------------------------------------------------------ cómputo
    const cluster = new ecs.Cluster(this, 'Cluster', { vpc, containerInsightsV2: ecs.ContainerInsights.ENABLED });
    const platform = { cpuArchitecture: ecs.CpuArchitecture.ARM64, operatingSystemFamily: ecs.OperatingSystemFamily.LINUX };

    const apiImage = ecs.ContainerImage.fromAsset(repoRoot, {
      file: 'apps/api/Dockerfile',
      platform: ecr.Platform.LINUX_ARM64,
    });
    const webImage = ecs.ContainerImage.fromAsset(repoRoot, {
      file: 'apps/web/Dockerfile',
      platform: ecr.Platform.LINUX_ARM64,
    });

    const apiTask = new ecs.FargateTaskDefinition(this, 'ApiTask', { cpu: 512, memoryLimitMiB: 1024, runtimePlatform: platform });
    apiTask.addContainer('api', {
      image: apiImage,
      portMappings: [{ containerPort: 4000 }],
      // SIGTERM -> la API termina lo que está en curso y cierra el pool (ver server.ts).
      stopTimeout: cdk.Duration.seconds(30),
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: 'api', logRetention: logs.RetentionDays.TWO_WEEKS }),
      environment: {
        PORT: '4000',
        RUN_MIGRATIONS: 'true', // seguro con varias tareas: las migraciones toman un advisory lock
        DB_HOST: db.dbInstanceEndpointAddress,
        DB_PORT: db.dbInstanceEndpointPort,
        DB_NAME: 'gannar',
        DB_POOL_MAX: '20',
        EXPOSURE_SHARDS: '8',
        LOG_LEVEL: 'info',
        // Rechazos y solicitudes lentas siempre; 1 de cada 20 decisiones aceptadas (ver README, costos).
        LOG_ACCEPTED_SAMPLE: '0.05',
        // RDS exige TLS. Cifrado sin verificar el certificado: el tráfico va por subredes privadas.
        // Endurecimiento posible: incluir el bundle de CA de RDS y usar verify-full.
        PGSSLMODE: 'no-verify',
        DEFAULT_PLAYER_BALANCE: '1000.00',
        GIT_SHA: props.gitSha,
      },
      secrets: {
        DB_USER: ecs.Secret.fromSecretsManager(db.secret!, 'username'),
        DB_PASSWORD: ecs.Secret.fromSecretsManager(db.secret!, 'password'),
      },
      healthCheck: {
        command: ['CMD-SHELL', "node -e \"fetch('http://127.0.0.1:4000/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))\""],
        interval: cdk.Duration.seconds(10),
        timeout: cdk.Duration.seconds(3),
        retries: 3,
        startPeriod: cdk.Duration.seconds(30),
      },
    });

    const webTask = new ecs.FargateTaskDefinition(this, 'WebTask', { cpu: 256, memoryLimitMiB: 512, runtimePlatform: platform });
    webTask.addContainer('web', {
      image: webImage,
      portMappings: [{ containerPort: 3000 }],
      // El runtime de ECS fija HOSTNAME al nombre del contenedor y Next.js escucharía solo en esa IP
      // (el health check a 127.0.0.1 fallaría). Se fuerza aquí, no en el Dockerfile.
      environment: { HOSTNAME: '0.0.0.0', PORT: '3000' },
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: 'web', logRetention: logs.RetentionDays.TWO_WEEKS }),
      healthCheck: {
        command: ['CMD-SHELL', "node -e \"fetch('http://127.0.0.1:3000/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))\""],
        interval: cdk.Duration.seconds(10),
        timeout: cdk.Duration.seconds(3),
        retries: 3,
        startPeriod: cdk.Duration.seconds(20),
      },
    });

    const serviceDefaults = {
      cluster,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      minHealthyPercent: 100, // un despliegue nunca baja de la capacidad actual
      maxHealthyPercent: 200,
      circuitBreaker: { rollback: true },
      availabilityZoneRebalancing: ecs.AvailabilityZoneRebalancing.ENABLED,
    };
    const apiService = new ecs.FargateService(this, 'ApiService', {
      ...serviceDefaults,
      taskDefinition: apiTask,
      desiredCount: props.apiDesiredCount,
      healthCheckGracePeriod: cdk.Duration.seconds(60),
    });
    const webService = new ecs.FargateService(this, 'WebService', {
      ...serviceDefaults,
      taskDefinition: webTask,
      desiredCount: 2,
      healthCheckGracePeriod: cdk.Duration.seconds(60),
    });
    db.connections.allowDefaultPortFrom(apiService, 'API to Postgres');

    // ------------------------------------------------------------------ balanceador
    const alb = new elbv2.ApplicationLoadBalancer(this, 'Alb', {
      vpc,
      internetFacing: true,
      http2Enabled: true,
      dropInvalidHeaderFields: true,
      idleTimeout: cdk.Duration.seconds(60),
    });

    const targetDefaults = {
      vpc,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targetType: elbv2.TargetType.IP,
      deregistrationDelay: cdk.Duration.seconds(30),
    };
    const apiTg = new elbv2.ApplicationTargetGroup(this, 'ApiTg', {
      ...targetDefaults,
      port: 4000,
      healthCheck: {
        path: '/health/live',
        interval: cdk.Duration.seconds(10),
        timeout: cdk.Duration.seconds(5),
        healthyThresholdCount: 2,
        unhealthyThresholdCount: 2,
      },
    });
    const webTg = new elbv2.ApplicationTargetGroup(this, 'WebTg', {
      ...targetDefaults,
      port: 3000,
      healthCheck: { path: '/', interval: cdk.Duration.seconds(15), healthyThresholdCount: 2, unhealthyThresholdCount: 3 },
    });
    apiTg.addTarget(apiService);
    webTg.addTarget(webService);
    apiService.connections.allowFrom(alb, ec2.Port.tcp(4000), 'ALB to API');
    webService.connections.allowFrom(alb, ec2.Port.tcp(3000), 'ALB to Web');

    let listener: elbv2.ApplicationListener;
    let extraConditions: elbv2.ListenerCondition[] = [];
    let publicUrl: string;

    if (useDomain) {
      // --- HTTPS directo en el ALB con certificado de ACM validado por DNS.
      const zone = route53.HostedZone.fromHostedZoneAttributes(this, 'Zone', {
        hostedZoneId: props.hostedZoneId!,
        zoneName: props.hostedZoneName!,
      });
      const cert = new acm.Certificate(this, 'Cert', {
        domainName: props.domainName!,
        validation: acm.CertificateValidation.fromDns(zone),
      });
      listener = alb.addListener('Https', {
        port: 443,
        certificates: [cert],
        sslPolicy: elbv2.SslPolicy.RECOMMENDED_TLS,
        defaultAction: elbv2.ListenerAction.fixedResponse(404, { contentType: 'text/plain', messageBody: 'not found' }),
      });
      alb.addListener('HttpRedirect', {
        port: 80,
        defaultAction: elbv2.ListenerAction.redirect({ protocol: 'HTTPS', port: '443', permanent: true }),
      });
      new route53.ARecord(this, 'Alias', {
        zone,
        recordName: props.domainName!,
        target: route53.RecordTarget.fromAlias(new targets.LoadBalancerTarget(alb)),
      });
      publicUrl = `https://${props.domainName}`;
    } else {
      // --- Sin dominio propio: CloudFront entrega HTTPS (*.cloudfront.net) y el ALB solo atiende
      // solicitudes que traigan el encabezado secreto que CloudFront agrega.
      const originSecret = new secrets.Secret(this, 'OriginSecret', {
        generateSecretString: { excludePunctuation: true, passwordLength: 32 },
      });
      const header = originSecret.secretValue.unsafeUnwrap();
      listener = alb.addListener('Http', {
        port: 80,
        defaultAction: elbv2.ListenerAction.fixedResponse(403, { contentType: 'text/plain', messageBody: 'forbidden' }),
      });
      extraConditions = [elbv2.ListenerCondition.httpHeader('X-Origin-Verify', [header])];
      const cdn = new cloudfront.Distribution(this, 'Cdn', {
        comment: 'Gannar billetera: front, back office y API',
        httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
        defaultBehavior: {
          origin: new origins.LoadBalancerV2Origin(alb, {
            protocolPolicy: cloudfront.OriginProtocolPolicy.HTTP_ONLY,
            customHeaders: { 'X-Origin-Verify': header },
            readTimeout: cdk.Duration.seconds(30),
          }),
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED, // es una billetera: nada se cachea
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          compress: true,
        },
      });
      publicUrl = `https://${cdn.distributionDomainName}`;
    }

    // Rutas: /api/*, /wallet/* y /health* van a la API; todo lo demás al front.
    listener.addAction('Api', {
      priority: 10,
      conditions: [...extraConditions, elbv2.ListenerCondition.pathPatterns(['/api/*', '/wallet/*', '/health', '/health/*'])],
      action: elbv2.ListenerAction.forward([apiTg]),
    });
    listener.addAction('Web', {
      priority: 100,
      conditions: [...extraConditions, elbv2.ListenerCondition.pathPatterns(['/*'])],
      action: elbv2.ListenerAction.forward([webTg]),
    });

    // ------------------------------------------------------------------ escalado
    const scaling = apiService.autoScaleTaskCount({ minCapacity: props.apiDesiredCount, maxCapacity: 6 });
    scaling.scaleOnCpuUtilization('Cpu', {
      targetUtilizationPercent: 55,
      scaleOutCooldown: cdk.Duration.minutes(1),
      scaleInCooldown: cdk.Duration.minutes(5),
    });
    scaling.scaleOnRequestCount('Requests', {
      requestsPerTarget: 30_000, // por minuto y tarea (~500 req/s)
      targetGroup: apiTg,
      scaleOutCooldown: cdk.Duration.minutes(1),
      scaleInCooldown: cdk.Duration.minutes(5),
    });

    // ------------------------------------------------------------------ observabilidad
    const topic = new sns.Topic(this, 'Alarms', { displayName: 'Gannar billetera - alarmas' });
    if (props.alarmEmail) topic.addSubscription(new subs.EmailSubscription(props.alarmEmail));
    const alarmAction = new cwActions.SnsAction(topic);

    const p99 = apiTg.metrics.targetResponseTime({ statistic: 'p99', period: cdk.Duration.minutes(1) });
    const target5xx = apiTg.metrics.httpCodeTarget(elbv2.HttpCodeTarget.TARGET_5XX_COUNT, { period: cdk.Duration.minutes(1) });
    const unhealthy = apiTg.metrics.unhealthyHostCount({ period: cdk.Duration.minutes(1) });
    const dbCpu = db.metricCPUUtilization({ period: cdk.Duration.minutes(1) });
    const dbConns = db.metricDatabaseConnections({ period: cdk.Duration.minutes(1) });

    const alarms: cw.Alarm[] = [
      new cw.Alarm(this, 'ApiP99', {
        metric: p99,
        threshold: 0.3,
        evaluationPeriods: 5,
        datapointsToAlarm: 3,
        alarmDescription: 'p99 de la API supera 300 ms (objetivo del servicio)',
        treatMissingData: cw.TreatMissingData.NOT_BREACHING,
      }),
      new cw.Alarm(this, 'Api5xx', {
        metric: target5xx,
        threshold: 5,
        evaluationPeriods: 2,
        alarmDescription: 'La API devuelve errores 5xx',
        treatMissingData: cw.TreatMissingData.NOT_BREACHING,
      }),
      new cw.Alarm(this, 'ApiUnhealthy', {
        metric: unhealthy,
        threshold: 1,
        evaluationPeriods: 2,
        alarmDescription: 'Hay una instancia de la API fuera de servicio',
        treatMissingData: cw.TreatMissingData.NOT_BREACHING,
      }),
      new cw.Alarm(this, 'DbCpu', { metric: dbCpu, threshold: 80, evaluationPeriods: 5, datapointsToAlarm: 3, alarmDescription: 'CPU de Postgres > 80 %' }),
      new cw.Alarm(this, 'DbConnections', { metric: dbConns, threshold: 300, evaluationPeriods: 3, alarmDescription: 'Demasiadas conexiones a Postgres' }),
      new cw.Alarm(this, 'DbStorage', {
        metric: db.metricFreeStorageSpace({ period: cdk.Duration.minutes(5) }),
        comparisonOperator: cw.ComparisonOperator.LESS_THAN_THRESHOLD,
        threshold: 5 * 1024 ** 3,
        evaluationPeriods: 1,
        alarmDescription: 'Quedan menos de 5 GB en la base',
      }),
    ];
    alarms.forEach((a) => a.addAlarmAction(alarmAction));

    const dashboard = new cw.Dashboard(this, 'Dashboard', { dashboardName: 'gannar-billetera' });
    dashboard.addWidgets(
      new cw.GraphWidget({
        title: 'Latencia de la API (objetivo p99 < 300 ms)',
        width: 12,
        left: [
          apiTg.metrics.targetResponseTime({ statistic: 'p50', label: 'p50' }),
          apiTg.metrics.targetResponseTime({ statistic: 'p95', label: 'p95' }),
          apiTg.metrics.targetResponseTime({ statistic: 'p99', label: 'p99' }),
        ],
        leftAnnotations: [{ value: 0.3, label: '300 ms', color: '#e51a2a' }],
      }),
      new cw.GraphWidget({
        title: 'Solicitudes por minuto y errores 5xx',
        width: 12,
        left: [apiTg.metrics.requestCount({ statistic: 'Sum' })],
        right: [target5xx],
      }),
    );
    dashboard.addWidgets(
      new cw.GraphWidget({
        title: 'Tareas de la API: CPU y memoria',
        width: 8,
        left: [apiService.metricCpuUtilization(), apiService.metricMemoryUtilization()],
      }),
      new cw.GraphWidget({ title: 'Instancias sanas / no sanas', width: 8, left: [apiTg.metrics.healthyHostCount(), unhealthy] }),
      new cw.GraphWidget({ title: 'Postgres: CPU y conexiones', width: 8, left: [dbCpu], right: [dbConns] }),
    );

    // ------------------------------------------------------------------ salidas
    new cdk.CfnOutput(this, 'Url', { value: publicUrl, description: 'URL pública (front, back office y API)' });
    new cdk.CfnOutput(this, 'ProviderEndpoint', { value: `${publicUrl}/wallet/reserve`, description: 'Base de las operaciones del proveedor' });
    new cdk.CfnOutput(this, 'Commit', { value: props.gitSha, description: 'Commit de git desplegado (también en GET /health)' });
    new cdk.CfnOutput(this, 'AlbDns', { value: alb.loadBalancerDnsName });
    new cdk.CfnOutput(this, 'DbEndpoint', { value: db.dbInstanceEndpointAddress });
    new cdk.CfnOutput(this, 'DbSecretArn', { value: db.secret!.secretArn });
    new cdk.CfnOutput(this, 'DashboardUrl', { value: `https://${this.region}.console.aws.amazon.com/cloudwatch/home?region=${this.region}#dashboards:name=gannar-billetera` });
  }
}
