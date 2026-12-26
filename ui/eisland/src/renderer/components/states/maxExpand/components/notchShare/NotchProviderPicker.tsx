import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ModelProtocol } from '@notchshare/../sdk/candidate';
import catalog from './model-presets.json';

type Preset = { name: string; protocol: ModelProtocol; url: string; group: 'official' | 'local' | 'relay' };
type Category = 'account' | 'official' | 'relay' | 'cloud' | 'local';
export type AccountProvider = 'codex' | 'claude' | 'copilot' | 'grok';
type Card = { name: string; category: Category; variants: Preset[] };
const sections: Category[] = ['account', 'official', 'relay', 'cloud', 'local'];
const providerCards = new Map<string, Card>();
const groupNames = ['accountCodex', 'accountClaude', 'accountCopilot', 'accountGrok'] as const;
const accountIds: AccountProvider[] = ['codex', 'claude', 'copilot', 'grok'];

for (const entry of catalog as Preset[]) {
  const host = new URL(entry.url).hostname;
  const cloud = /(^|\.)(aliyuncs\.com|volces\.com|amazonaws\.com|tencentcloudapi\.com|myhuaweicloud\.com|azure\.com|azure\.ai|aiplatform\.googleapis\.com)$/.test(host);
  const category = cloud ? 'cloud' : entry.group;
  let name = entry.name.split(' · ')[0].replace(/（[^）]+）| \([^)]*\)$/g, '');
  if (/^Kimi (Code|开放平台)/.test(name) && category === 'official') name = 'Kimi';
  if (/^(SiliconFlow|硅基流动)$/.test(name) && category === 'official') name = 'SiliconFlow · 硅基流动';
  const key = category + '/' + name.toLocaleLowerCase();
  let card = providerCards.get(key);
  if (!card) providerCards.set(key, card = { name, category, variants: [] });
  card.variants.push(entry);
}
const cards = [...providerCards.values()];
const ordered = (group: Category) => cards.filter(card => card.category === group)
  .sort((a, b) => Number(b.name === 'OpenAI') - Number(a.name === 'OpenAI') || a.name.localeCompare(b.name, 'en'));

export const openAiPreset = (catalog as Preset[]).find(entry => entry.name === 'OpenAI')!;

export function NotchProviderPicker({ choose, openAccount }: {
  choose: (variant?: Preset) => void;
  openAccount: (provider: AccountProvider) => void;
}) {
  const { t } = useTranslation();
  const label = (key: string) => t('notchModels.' + key);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<Category | 'all'>('all');
  const [expanded, setExpanded] = useState<Category[]>([]);
  const [versionCard, setVersionCard] = useState<Card>();
  const query = search.trim().toLocaleLowerCase();
  const matches = (value: string) => value.toLocaleLowerCase().includes(query);
  const visibleCards = new Map(sections.filter(section => section !== 'account').map(section =>
    [section, ordered(section).filter(card => matches(card.name) ||
      card.variants.some(variant => matches(variant.name + ' ' + variant.url)))]));
  const accounts = accountIds.map((id, index) => ({ id, name: label(groupNames[index]) }))
    .filter(account => matches(account.name + ' ' + account.id + (account.id === 'codex' ? ' openai chatgpt' : '')));
  const count = (key: Category) => key === 'account' ? accounts.length : visibleCards.get(key)?.length ?? 0;
  const total = sections.reduce((sum, key) => sum + count(key), 0);

  if (versionCard) return <section className="settings-card notch-provider-versions">
    <div className="notch-model-heading"><strong>{versionCard.name}</strong>
      <button type="button" className="settings-button" onClick={() => setVersionCard(undefined)}>{label('back')}</button></div>
    {versionCard.variants.map(variant => <button type="button" className="notch-provider-card" key={variant.url + '/' + variant.protocol}
      data-model-provider-version onClick={() => choose(variant)}>
      <strong>{variant.name}</strong><small>{label(variant.protocol)} · {variant.url}</small>
    </button>)}
  </section>;

  return <section className="notch-provider-picker" aria-label={label('provider')} data-model-provider-picker>
    <input className="settings-field-input" type="search" aria-label={label('searchProvider')} placeholder={label('searchProvider')}
      value={search} onChange={event => { setSearch(event.target.value); setExpanded([]); }} />
    <div className="notch-provider-layout">
      <nav className="notch-provider-categories" aria-label={label('providerCategories')}>
        {(['all', ...sections] as const).map(key => <button type="button" key={key} data-provider-category={key}
          aria-pressed={category === key} onClick={() => setCategory(key)}>
          <span>{label(key)}</span><small>{key === 'all' ? total : count(key)}</small></button>)}
      </nav>
      <div className="notch-provider-results">
        {category === 'all' && !query && <div className="notch-provider-grid">
          <button type="button" data-model-provider-custom className="notch-provider-card" onClick={() => choose()}>
            <strong>{label('custom')}</strong><small>{label('customHint')}</small>
          </button>
        </div>}
        {(category === 'all' || category === 'account') && accounts.length > 0 && <>
          <h3>{label('account')}</h3>
          <div className="notch-provider-grid">{accounts.map(({ id, name }) =>
            <button key={id} type="button" className="notch-provider-card" data-provider-account={id} onClick={() => openAccount(id)}>
              <strong>{name}</strong><small>{label(id === 'codex' ? 'accountConnect' : 'accountOfficial')}</small>
            </button>)}</div>
        </>}
        {sections.filter(section => section !== 'account').filter(section => category === 'all' || category === section).map(section => {
          const group = visibleCards.get(section) ?? [];
          if (!group.length) return null;
          const shown = expanded.includes(section) ? group : group.slice(0, 12);
          return <section key={section}><h3>{label(section)}</h3>
            <div className="notch-provider-grid">{shown.map(card => <button type="button" key={card.name}
              className="notch-provider-card" data-model-provider-card={card.name}
              onClick={() => {
                if (card.variants.includes(openAiPreset)) choose(openAiPreset);
                else if (card.variants.length > 1) setVersionCard(card);
                else choose(card.variants[0]);
              }}>
              <strong>{card.name}</strong><small>{new URL(card.variants[0].url).host}
                {card.variants.length > 1 && ' · ' + t('notchModels.versionCount', { count: card.variants.length })}</small>
            </button>)}</div>
            {shown.length < group.length && <button type="button" className="settings-button notch-provider-more"
              onClick={() => setExpanded([...expanded, section])}>{label('showMore')}</button>}
          </section>;
        })}
        {!total && <p role="status">{label('noProviders')}</p>}
      </div>
    </div>
  </section>;
}
