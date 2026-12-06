import { Trans, useTranslation } from 'react-i18next';

import { formatRoute } from '../../shared/lib/nav/route.ts';
import { improvementsRoute } from '../../shared/lib/nav/improvementsRoute.ts';
import { LinkTabs } from '../../shared/ui/layout/LinkTabs.tsx';
import {
  SETTINGS_GROUPS_BY_SCOPE,
  SETTINGS_SCOPES,
  errorsByGroup,
  type SettingsGroup,
  type SettingsScope,
} from '../../shared/lib/nav/settingsGroups.ts';
import { Alert } from '../../shared/ui/feedback/alert.tsx';
import { ConfigErrors } from '../../shared/ui/layout/EntryList.tsx';
import { settingsRouteOfSwarmTarget } from '../swarm/index.ts';
import { SettingsTarget } from './SettingsTarget.tsx';
import { GroupBody } from './page/GroupBody.tsx';
import { GroupNav } from './page/GroupNav.tsx';
import { hrefOf, SYSTEM_LINK } from './page/hrefOf.ts';
import type { SettingsPageProps } from './page/types.ts';
import { useSettingsConfig } from './page/useSettingsConfig.ts';

/** The directory or file a group edits, shown above the groups. */
function targetOf(
  props: SettingsPageProps,
  config: ReturnType<typeof useSettingsConfig>['config'],
): string | null {
  const { group, scope } = props;
  // the swarm of the shared tab saves into the shared directory; the project one by level
  if (group === 'swarm') return scope === 'global' && config ? config.directories.global : null;
  const isForm =
    group !== 'tags' &&
    group !== 'queue' &&
    group !== 'observers' &&
    group !== 'projects' &&
    group !== 'integrations';
  return isForm ? (config?.settingsFiles[scope].file ?? null) : null;
}

/**
 * The settings page: tabs «Shared» and «Project», the groups of the tab in the column on the
 * left, the form of the open group beside it.
 */
export default function SettingsPage(props: SettingsPageProps) {
  const { t } = useTranslation();
  const { scope, group, repository, repositories } = props;
  const settings = useSettingsConfig(props.api, props.dirty);
  const { config, failure, leave } = settings;
  const errors = errorsByGroup(config?.errors ?? []);
  const tabGroup = (target: SettingsScope): SettingsGroup =>
    (SETTINGS_GROUPS_BY_SCOPE[target] as readonly string[]).includes(group) ? group : 'general';
  // the tab of the window stays when the settings tab changes; its entry does not
  const tabHref = (target: SettingsScope) =>
    tabGroup(target) === 'swarm'
      ? formatRoute(settingsRouteOfSwarmTarget(target, { tab: props.swarm.tab, entry: null }))
      : hrefOf(target, tabGroup(target));
  return (
    <div className="flex w-full flex-col gap-4 p-4">
      <LinkTabs
        label={t('settingsPage.tabs')}
        tabs={SETTINGS_SCOPES.map((tab) => ({
          key: tab,
          label: t(`settingsPage.scope.${tab}`),
          href: tabHref(tab),
          selected: tab === scope,
          onClick: leave(tabHref(tab)),
        }))}
      />
      <a
        className="self-start text-sm text-primary underline"
        href={formatRoute(improvementsRoute({ project: scope === 'project' ? repository : null }))}
        onClick={leave(
          formatRoute(improvementsRoute({ project: scope === 'project' ? repository : null })),
        )}
      >
        {t('nav.improvements')}
      </a>
      <SettingsTarget
        scope={scope}
        repository={repository}
        repositories={repositories}
        onSelectRepository={props.onSelectRepository}
        file={targetOf(props, config)}
        note={
          group === 'projects'
            ? t('settingsPage.projectsNote')
            : group === 'swarm' && scope === 'project'
              ? t('settingsPage.swarmNoteProject')
              : null
        }
        anyProject={props.registry.length > 0}
        allProjects={props.allProjects}
      />
      {scope === 'project' && repositories.length === 0 ? null : (
        <div className="grid w-full gap-4 lg:grid-cols-[14rem_minmax(0,1fr)] lg:items-start">
          <GroupNav
            groups={SETTINGS_GROUPS_BY_SCOPE[scope]}
            scope={scope}
            group={group}
            errors={errors}
            leave={leave}
          />
          <div className="flex min-w-0 flex-col gap-3" data-group={group} data-scope={scope}>
            <h2 className="text-lg font-semibold">{t(`settingsPage.group.${group}`)}</h2>
            <p className="text-sm text-muted-foreground">{t(`settingsPage.about.${group}`)}</p>
            {group === 'runtimes' ? (
              <p className="text-sm text-muted-foreground">{t('settingsPage.runtimeNote')}</p>
            ) : group === 'system' ? (
              <p className="text-sm text-muted-foreground">
                <Trans
                  i18nKey="settingsPage.restartNote"
                  components={{ link: <a className="underline" href={SYSTEM_LINK} /> }}
                />
              </p>
            ) : null}
            {failure ? <Alert variant="destructive">{failure}</Alert> : null}
            {group !== 'tags' && config ? <ConfigErrors errors={errors.get(group) ?? []} /> : null}
            <GroupBody props={props} settings={settings} />
          </div>
        </div>
      )}
    </div>
  );
}
