import type { DeepLClient } from '../../api/deepl-client.js';
import type { ConfigService } from '../../storage/config.js';
import type { CacheService } from '../../storage/cache.js';
import type { DeepLClientOptions } from '../../api/http-client.js';
import type { GlossaryCommand } from './glossary.js';
import type { TmCommand } from './tm.js';
import type { AdminCommand } from './admin.js';
import type { WriteCommand } from './write.js';
import type { StyleRulesCommand } from './style-rules.js';
import type { UsageCommand } from './usage.js';
import type { TranslateCommand } from './translate.js';
import type { WatchCommand } from './watch.js';
import type { VoiceCommand } from './voice.js';
import type { DetectCommand } from './detect.js';
import type { LanguagesCommand } from './languages.js';
import type { SyncCommand } from './sync-command.js';

export type CreateDeepLClient = (
  overrideBaseUrl?: string
) => Promise<DeepLClient>;
export type GetApiKeyAndOptions = () => {
  apiKey: string;
  options: DeepLClientOptions;
};

export interface ServiceDeps {
  createDeepLClient: CreateDeepLClient;
  getApiKeyAndOptions: GetApiKeyAndOptions;
  getConfigService: () => ConfigService;
  getCacheService: () => Promise<CacheService | undefined>;
  handleError: (error: unknown) => never;
}

export async function createGlossaryCommand(
  createDeepLClient: CreateDeepLClient
): Promise<GlossaryCommand> {
  const client = await createDeepLClient();
  const { GlossaryService } = await import('../../services/glossary.js');
  const { GlossaryCommand: GlossaryCmd } = await import('./glossary.js');
  const glossaryService = new GlossaryService(client);
  return new GlossaryCmd(glossaryService);
}

export async function createTmCommand(
  createDeepLClient: CreateDeepLClient
): Promise<TmCommand> {
  const client = await createDeepLClient();
  const { TmCommand: TmCmd } = await import('./tm.js');
  return new TmCmd(client);
}

export async function createAdminCommand(
  createDeepLClient: CreateDeepLClient,
  getApiKeyAndOptions?: GetApiKeyAndOptions
): Promise<AdminCommand> {
  const client = await createDeepLClient();
  const { AdminService } = await import('../../services/admin.js');
  const { AdminCommand: AdminCmd } = await import('./admin.js');
  const adminService = new AdminService(client, getApiKeyAndOptions);
  return new AdminCmd(adminService);
}

export async function createWriteCommand(
  deps: Pick<
    ServiceDeps,
    'createDeepLClient' | 'getConfigService' | 'getCacheService'
  >
): Promise<WriteCommand> {
  const client = await deps.createDeepLClient();
  const { WriteService } = await import('../../services/write.js');
  const { WriteCommand: WriteCmd } = await import('./write.js');
  const configService = deps.getConfigService();
  const writeService = new WriteService(
    client,
    configService,
    await deps.getCacheService()
  );
  return new WriteCmd(writeService);
}

export async function createStyleRulesCommand(
  createDeepLClient: CreateDeepLClient
): Promise<StyleRulesCommand> {
  const client = await createDeepLClient();
  const { StyleRulesService } = await import('../../services/style-rules.js');
  const { StyleRulesCommand: StyleRulesCmd } = await import('./style-rules.js');
  const styleRulesService = new StyleRulesService(client);
  return new StyleRulesCmd(styleRulesService);
}

export async function createUsageCommand(
  createDeepLClient: CreateDeepLClient
): Promise<UsageCommand> {
  const client = await createDeepLClient();
  const { UsageService } = await import('../../services/usage.js');
  const { UsageCommand: UsageCmd } = await import('./usage.js');
  const usageService = new UsageService(client);
  return new UsageCmd(usageService);
}

export async function createTranslateCommand(
  deps: Pick<
    ServiceDeps,
    'createDeepLClient' | 'getConfigService' | 'getCacheService'
  >,
  overrideBaseUrl?: string
): Promise<TranslateCommand> {
  const client = await deps.createDeepLClient(overrideBaseUrl);
  const { TranslationService } = await import('../../services/translation.js');
  const { DocumentTranslationService } =
    await import('../../services/document-translation.js');
  const { GlossaryService } = await import('../../services/glossary.js');
  const { TranslateCommand: TranslateCmd } = await import('./translate.js');
  const configService = deps.getConfigService();
  const translationService = new TranslationService(
    client,
    configService,
    await deps.getCacheService()
  );
  const documentTranslationService = new DocumentTranslationService(client);
  const glossaryService = new GlossaryService(client);
  return new TranslateCmd(
    translationService,
    documentTranslationService,
    glossaryService,
    configService
  );
}

export async function createWatchCommand(
  deps: Pick<
    ServiceDeps,
    'createDeepLClient' | 'getConfigService' | 'getCacheService'
  >
): Promise<WatchCommand> {
  const client = await deps.createDeepLClient();
  const { TranslationService } = await import('../../services/translation.js');
  const { GlossaryService } = await import('../../services/glossary.js');
  const { WatchCommand: WatchCmd } = await import('./watch.js');
  const translationService = new TranslationService(
    client,
    deps.getConfigService(),
    await deps.getCacheService()
  );
  const glossaryService = new GlossaryService(client);
  return new WatchCmd(
    translationService,
    glossaryService,
    deps.getConfigService()
  );
}

export async function createDetectCommand(
  createDeepLClient: CreateDeepLClient
): Promise<DetectCommand> {
  const client = await createDeepLClient();
  const { DetectService } = await import('../../services/detect.js');
  const { DetectCommand: DetectCmd } = await import('./detect.js');
  const detectService = new DetectService(client);
  return new DetectCmd(detectService);
}

export async function createLanguagesCommand(
  client: DeepLClient | null
): Promise<LanguagesCommand> {
  const { LanguagesService } = await import('../../services/languages.js');
  const { LanguagesCommand: LanguagesCmd } = await import('./languages.js');
  const languagesService = new LanguagesService(client);
  return new LanguagesCmd(languagesService);
}

export async function createVoiceCommand(
  getApiKeyAndOptions: GetApiKeyAndOptions
): Promise<VoiceCommand> {
  const { apiKey, options } = getApiKeyAndOptions();
  if (options.baseUrl) {
    const { validateApiUrl } = await import('../../utils/validate-url.js');
    validateApiUrl(options.baseUrl);
  }
  const { VoiceClient } = await import('../../api/voice-client.js');
  const { VoiceService } = await import('../../services/voice.js');
  const { VoiceCommand: VoiceCmd } = await import('./voice.js');
  const voiceClient = new VoiceClient(apiKey, options);
  const voiceService = new VoiceService(voiceClient);
  return new VoiceCmd(voiceService);
}

/**
 * Whether an API key is configured, by the precedence `createDeepLClient`
 * applies: the stored key, else `DEEPL_API_KEY`.
 */
export function apiKeyConfigured(config: ConfigService): boolean {
  return Boolean(
    config.getValue<string>('auth.apiKey') ?? process.env['DEEPL_API_KEY']
  );
}

/**
 * A client that is created on its first method call, through `create`. A run
 * that never calls the API therefore needs no key, and one that does fails at
 * that call exactly as an eager `createDeepLClient` would have. A non-method
 * property has no meaningful value before the client exists, so reading one
 * then throws the missing-key `AuthError`.
 */
export async function deferredDeepLClient(
  create: () => Promise<DeepLClient>
): Promise<DeepLClient> {
  const { DeepLClient: Client } = await import('../../api/deepl-client.js');
  const { AuthError } = await import('../../utils/errors.js');
  let created: DeepLClient | undefined;
  let pending: Promise<DeepLClient> | undefined;
  const resolve = (): Promise<DeepLClient> => {
    pending ??= create().then((client) => (created = client));
    return pending;
  };
  return new Proxy(Object.create(Client.prototype) as DeepLClient, {
    get(target, prop) {
      if (created) {
        const value: unknown = Reflect.get(created, prop, created);
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(created)
          : value;
      }
      const descriptor = Object.getOwnPropertyDescriptor(
        Client.prototype,
        prop
      );
      // Anything DeepLClient does not declare (Object.prototype members,
      // inspection symbols, `then`) is answered without creating the client.
      if (!descriptor || prop === 'constructor') {
        return Reflect.get(target, prop) as unknown;
      }
      if (typeof descriptor.value === 'function') {
        return async (...args: unknown[]) => {
          const client = await resolve();
          const method = Reflect.get(client, prop, client) as (
            ...a: unknown[]
          ) => unknown;
          return method.apply(client, args);
        };
      }
      throw new AuthError('API key not set');
    },
  });
}

export interface CreateSyncCommandOptions {
  /**
   * For the modes that are not expected to call the API (`--frozen`,
   * `--dry-run`): with no API key configured, give sync a client whose every
   * API call throws the missing-key `AuthError`, instead of failing before the
   * run starts. With a key, the client is created up front as usual.
   */
  deferClient?: boolean;
}

export async function createSyncCommand(
  deps: Pick<
    ServiceDeps,
    'createDeepLClient' | 'getConfigService' | 'getCacheService'
  >,
  options: CreateSyncCommandOptions = {}
): Promise<SyncCommand> {
  const configService = deps.getConfigService();
  const keyConfigured = apiKeyConfigured(configService);
  // The keyless client throws AuthError itself: `createDeepLClient` would
  // report the missing key through handleError, which exits the process
  // mid-run and skips sync's lock release and backup restore.
  const client =
    options.deferClient && !keyConfigured
      ? await deferredDeepLClient(async () => {
          const { AuthError } = await import('../../utils/errors.js');
          throw new AuthError('API key not set');
        })
      : await deps.createDeepLClient();
  const { TranslationService } = await import('../../services/translation.js');
  const { GlossaryService } = await import('../../services/glossary.js');
  const { SyncService } = await import('../../sync/sync-service.js');
  const { SyncCommand: SyncCmd } = await import('./sync-command.js');
  const { createDefaultRegistry } = await import('../../formats/index.js');

  const translationService = new TranslationService(
    client,
    configService,
    await deps.getCacheService()
  );
  const glossaryService = new GlossaryService(client);
  const formatRegistry = await createDefaultRegistry();
  const syncService = new SyncService(
    translationService,
    glossaryService,
    formatRegistry
  );
  return new SyncCmd(syncService, keyConfigured);
}
