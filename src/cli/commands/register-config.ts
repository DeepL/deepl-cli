import { Command, Option } from 'commander';
import chalk from 'chalk';
import type { ConfigService } from '../../storage/config.js';
import { Logger } from '../../utils/logger.js';
import { ValidationError } from '../../utils/errors.js';

export function registerConfig(
  program: Command,
  deps: {
    getConfigService: () => ConfigService;
    handleError: (error: unknown) => never;
  }
): void {
  const { getConfigService, handleError } = deps;

  program
    .command('config')
    .description('Manage configuration')
    .addHelpText(
      'after',
      `
Examples:
  $ deepl config set api.usePro true
  $ deepl config get auth.apiKey
  $ deepl config get --resolved-endpoint --format text
  $ deepl config list
  $ deepl config reset
`
    )
    .addCommand(
      new Command('get')
        .description('Get configuration value')
        .argument('[key]', 'Config key (dot notation) or empty for all')
        .addOption(
          new Option('--format <format>', 'Output format')
            .choices(['text', 'json'])
            .default('json')
        )
        .option(
          '--resolved-endpoint',
          'Print the API base URL a request would use and why, without the key or a network call'
        )
        .option(
          '--api-url <url>',
          'With --resolved-endpoint: resolve as if this --api-url were passed'
        )
        .action(
          async (
            key?: string,
            options?: {
              format?: string;
              resolvedEndpoint?: boolean;
              apiUrl?: string;
            }
          ) => {
            try {
              if (options?.apiUrl !== undefined && !options.resolvedEndpoint) {
                throw new ValidationError(
                  '--api-url only applies together with --resolved-endpoint'
                );
              }
              const { ConfigCommand: ConfigCmd } = await import('./config.js');
              const configCommand = new ConfigCmd(getConfigService());
              if (options?.resolvedEndpoint) {
                if (key !== undefined) {
                  throw new ValidationError(
                    `--resolved-endpoint takes no key (got "${key}"); run "deepl config get ${key}" for that value`
                  );
                }
                const resolved = configCommand.resolvedEndpoint(options.apiUrl);
                Logger.output(
                  options.format === 'text'
                    ? configCommand.formatResolvedEndpoint(resolved)
                    : JSON.stringify(resolved, null, 2)
                );
                return;
              }
              const value = await configCommand.get(key);
              if (options?.format === 'text') {
                Logger.output(configCommand.formatValue(key, value));
              } else {
                Logger.output(JSON.stringify(value ?? null, null, 2));
              }
            } catch (error) {
              handleError(error);
            }
          }
        )
    )
    .addCommand(
      new Command('set')
        .description('Set configuration value')
        .argument('<key>', 'Config key (dot notation)')
        .argument('<value>', 'Value to set')
        .action(async (key: string, value: string) => {
          try {
            const { ConfigCommand: ConfigCmd } = await import('./config.js');
            const configCommand = new ConfigCmd(getConfigService());
            await configCommand.set(key, value);
            let displayValue: string = value;
            if (key === 'auth.apiKey' && value.length > 8) {
              displayValue =
                value.substring(0, 4) +
                '...' +
                value.substring(value.length - 4);
            }
            Logger.success(chalk.green(`\u2713 Set ${key} = ${displayValue}`));
          } catch (error) {
            handleError(error);
          }
        })
    )
    .addCommand(
      new Command('list')
        .description('List all configuration values')
        .addOption(
          new Option('--format <format>', 'Output format')
            .choices(['text', 'json'])
            .default('json')
        )
        .action(async (options: { format?: string }) => {
          try {
            const { ConfigCommand: ConfigCmd } = await import('./config.js');
            const configCommand = new ConfigCmd(getConfigService());
            const config = await configCommand.list();
            if (options.format === 'text') {
              Logger.output(configCommand.formatConfig(config));
            } else {
              Logger.output(JSON.stringify(config, null, 2));
            }
          } catch (error) {
            handleError(error);
          }
        })
    )
    .addCommand(
      new Command('reset')
        .description('Reset configuration to defaults')
        .option('-y, --yes', 'Skip confirmation prompt')
        .action(async (options: { yes?: boolean }) => {
          try {
            if (!options.yes) {
              const { confirm } = await import('../../utils/confirm.js');
              const confirmed = await confirm({
                message: 'Reset all configuration to defaults?',
              });
              if (!confirmed) {
                Logger.info('Aborted.');
                return;
              }
            }

            const { ConfigCommand: ConfigCmd } = await import('./config.js');
            const configCommand = new ConfigCmd(getConfigService());
            await configCommand.reset();
            Logger.success(
              chalk.green('\u2713 Configuration reset to defaults')
            );
          } catch (error) {
            handleError(error);
          }
        })
    );
}
