// Admin › Settings — v2 layout from the Claude Design handoff
// ("SOW Tool - Desktop Settings v2.dc.html", 2026-10-06). Same Settings shape,
// new skin: sticky section nav, roster avatar chips with inline add (Enter
// commits, × removes with Undo), region-lead pill pickers drawn from
// fixedTags ∪ authors ∪ designers, live Slack phrase preview, and Data rows
// with a two-step inline "Clear all" confirm.

import { useContext, useEffect, useRef, useState } from 'react';
import { getBotConfig, putBotConfig, sendTestWebhook, type BotConfigView } from '../lib/api';
import { downloadExport, readImportFile } from '../lib/dataio';
import { WOLIS_CATEGORIES, fmtDur } from '../lib/implementationPlan';
import { defaultSettings } from '../lib/storage';
import {
  BACKUP_NOTICE_TEXT,
  TEAM_SETTINGS_SHARED_TEXT,
  TeamSettingsSyncContext,
  type SetSettings,
  savedLine as teamSavedLine,
} from '../lib/teamSettingsSync';
import type { Ahj, PostRecord, Region, Settings, WolisCategory, WolisItem } from '../types';

interface Props {
  settings: Settings;
  setSettings: SetSettings;
  records: PostRecord[];
  setRecords: (r: PostRecord[]) => void;
  ahjs: Ahj[];
  setAhjs: (a: Ahj[]) => void;
  toast: (text: string, action?: { label: string; fn: () => void }) => void;
}

type RosterKey = 'authors' | 'fixedTags' | 'designers' | 'clrAgents' | 'projectManagers' | 'utilities';

const ROSTERS: [RosterKey, string, string][] = [
  // The coordinator claim was removed 2026-11-15 (Aboud added Khaled Mattar
  // here and could not find him on the Board): since Phase 9 the coordinator
  // and Posting-as rosters come from Admin → Users (extraWorkRoster reads the
  // shared users store; this list is only its empty-store fallback).
  [
    'authors',
    'Authors (Posting as)',
    'Fallback roster only — the Posting-as and SOW coordinator lists come from Admin → Users. Add teammates THERE.',
  ],
  ['fixedTags', 'Fixed tags', 'Tagged on every post, before the region lead.'],
  ['designers', 'Designers / installers', 'The Designer / Installer dropdown in Compose.'],
  ['clrAgents', 'CLR agents', 'The CLR Agent dropdown in Compose.'],
  ['projectManagers', 'Project managers', 'The Project Manager dropdown in Compose.'],
  ['utilities', 'Utilities', 'The Utility dropdown in Compose. A TNMP utility sets the disconnect duration to 4–6 h.'],
];

const PHRASES: [keyof Settings['defaults'], string][] = [
  ['siteSurvey', 'Site Survey Feedback'],
  ['design', 'Design Feedback'],
  ['homeowner', 'Homeowner Feedback'],
];

// The webhook events the Bot API can emit (item 18). Kept in one place so the
// checkboxes and the save payload can't drift — and MUST match EVENTS in
// netlify/functions/botconfig.mts, which validates what this saves.
const BOT_EVENTS: [string, string][] = [
  ['project.created', 'Project created'],
  ['project.status_changed', 'Project status changed'],
  // 2026-12-01. Fires when the bot archives a project it created, via either
  // DELETE /projects/:id or reverting its own create batch.
  ['project.archived', 'Project archived'],
];

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');
}

export default function SettingsTab({ settings, setSettings, records, setRecords, ahjs, setAhjs, toast }: Props) {
  const importInput = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState<RosterKey | null>(null);
  const [input, setInput] = useState('');
  const [clearArmed, setClearArmed] = useState(false);
  const [resetArmed, setResetArmed] = useState(false);
  // WOLIS catalog (Aboud 2026-12-29): team-settings data, edited here.
  const [wolisAdding, setWolisAdding] = useState<WolisCategory | null>(null);
  const [wolisInput, setWolisInput] = useState('');
  // Save state of the TEAM copy, from App (lib/teamSettingsSync.ts).
  const teamSync = useContext(TeamSettingsSyncContext);

  // Bot API webhook (item 18). The stored secret is never sent back by the
  // server — only `hasSecret`. The secret input is write-only: blank on save
  // keeps the existing secret, a typed value replaces it.
  const [botConfig, setBotConfig] = useState<BotConfigView | null>(null);
  const [botLoaded, setBotLoaded] = useState<'loading' | 'ok' | 'error'>('loading');
  const [botEnabled, setBotEnabled] = useState(false);
  const [botUrl, setBotUrl] = useState('');
  const [botSecret, setBotSecret] = useState('');
  const [botEvents, setBotEvents] = useState<string[]>([]);
  const [botSaving, setBotSaving] = useState(false);
  const [botTesting, setBotTesting] = useState(false);

  useEffect(() => {
    getBotConfig()
      .then((cfg) => {
        setBotConfig(cfg);
        setBotEnabled(cfg.enabled);
        setBotUrl(cfg.webhookUrl);
        setBotEvents(cfg.events);
        setBotLoaded('ok');
      })
      .catch(() => setBotLoaded('error'));
  }, []);

  const toggleBotEvent = (event: string) =>
    setBotEvents((prev) => (prev.includes(event) ? prev.filter((e) => e !== event) : [...prev, event]));

  const saveBotConfig = async () => {
    setBotSaving(true);
    try {
      const patch: { enabled: boolean; webhookUrl: string; events: string[]; webhookSecret?: string } = {
        enabled: botEnabled,
        webhookUrl: botUrl.trim(),
        events: botEvents,
      };
      // Only send the secret when the admin typed one — blank keeps the stored one.
      if (botSecret) patch.webhookSecret = botSecret;
      const cfg = await putBotConfig(patch);
      // PUT responses carry no deliveries (api.ts fills []) — keep the tail
      // already on screen instead of blanking it until the next full GET.
      setBotConfig((prev) => ({ ...cfg, deliveries: cfg.deliveries.length ? cfg.deliveries : (prev?.deliveries ?? []) }));
      setBotEnabled(cfg.enabled);
      setBotUrl(cfg.webhookUrl);
      setBotEvents(cfg.events);
      setBotSecret('');
      toast('Bot API webhook saved.');
    } catch {
      toast('Could not save the webhook settings — check the connection and try again.');
    } finally {
      setBotSaving(false);
    }
  };

  // "Send test event" (Aboud 2026-11-30) — fires against the SAVED config
  // (an unsaved URL/secret edit isn't tested until Save runs first), so the
  // delivery log tells the truth about what's actually live.
  const sendTestEvent = async () => {
    setBotTesting(true);
    try {
      const delivery = await sendTestWebhook();
      setBotConfig((cfg) => (cfg ? { ...cfg, deliveries: [delivery, ...(cfg.deliveries ?? [])] } : cfg));
      toast(delivery.ok ? `Test event delivered — HTTP ${delivery.status}.` : `Test event failed — HTTP ${delivery.status || 'no response'}.`);
    } catch (err) {
      toast((err as { message?: string })?.message || 'Could not send the test event.');
    } finally {
      setBotTesting(false);
    }
  };

  const patch = (p: Partial<Settings>) => {
    setSettings({ ...settings, ...p });
  };

  const commitAdd = (key: RosterKey) => {
    const v = input.trim();
    if (!v) {
      setAdding(null);
      setInput('');
      return;
    }
    if (settings[key].some((n) => n.toLowerCase() === v.toLowerCase())) {
      toast(`${v} is already on the list.`);
      return;
    }
    patch({ [key]: [...settings[key], v] } as Partial<Settings>);
    setInput('');
  };

  const removeName = (key: RosterKey, label: string, name: string) => {
    const snapshot = settings[key];
    patch({ [key]: snapshot.filter((n) => n !== name) } as Partial<Settings>);
    toast(`Removed ${name} from ${label}.`, {
      label: 'Undo',
      fn: () => setSettings((latest) => ({ ...latest, [key]: snapshot })),
    });
  };

  const wolis = settings.wolis ?? [];
  const patchWolis = (list: WolisItem[]) => patch({ wolis: list });
  const editWolis = (id: string, p: Partial<WolisItem>) =>
    patchWolis(wolis.map((w) => (w.id === id ? { ...w, ...p } : w)));
  const removeWolis = (item: WolisItem) => {
    const snapshot = wolis;
    patchWolis(wolis.filter((w) => w.id !== item.id));
    toast(`Removed ${item.name} from the WOLIS catalog.`, {
      label: 'Undo',
      fn: () => setSettings((latest) => ({ ...latest, wolis: snapshot })),
    });
  };
  // Up/down swap within the item's own category; other categories' positions stay.
  const moveWolis = (item: WolisItem, dir: -1 | 1) => {
    const peers = wolis.filter((w) => w.cat === item.cat);
    const at = peers.findIndex((w) => w.id === item.id);
    const to = at + dir;
    if (at < 0 || to < 0 || to >= peers.length) return;
    const swapped = [...peers];
    [swapped[at], swapped[to]] = [swapped[to], swapped[at]];
    let i = 0;
    patchWolis(wolis.map((w) => (w.cat === item.cat ? swapped[i++] : w)));
  };
  const commitWolisAdd = (cat: WolisCategory) => {
    const name = wolisInput.trim();
    if (!name) {
      setWolisAdding(null);
      setWolisInput('');
      return;
    }
    if (wolis.some((w) => w.name.toLowerCase() === name.toLowerCase())) {
      toast(`${name} is already in the catalog.`);
      return;
    }
    const id = globalThis.crypto?.randomUUID?.() ?? `w${Date.now()}${Math.floor(Math.random() * 1e6)}`;
    patchWolis([...wolis, { id, name, cat, hours: 1, diff: 'M' }]);
    setWolisInput('');
  };

  const leadPool = [...new Set([...settings.fixedTags, ...settings.authors, ...settings.designers])];
  const liveCount = records.filter((r) => !r.deletedAt).length;

  // Wording history: until 2026-12-18 (Phase 0.5) this said "save instantly on
  // this device only" — true then, because rosters / leads / phrases lived only
  // in localStorage. Since Phase 1.1 (same day) they are ONE team copy on the
  // server, so the page says they are shared — and "synced to the team" only
  // once the save has actually landed (teamSavedLine). The Bot API section
  // below was always on the server.
  const savedLine = teamSavedLine(teamSync);

  const navItems: [string, string, string][] = [
    ['sv2-rosters', 'Rosters', String(ROSTERS.reduce((n, [k]) => n + settings[k].length, 0))],
    ['sv2-leads', 'Region leads', String(Object.values(settings.regionLead).filter(Boolean).length)],
    ['sv2-phrases', 'Default phrases', String(PHRASES.length)],
    ['sv2-wolis', 'WOLIS catalog', String((settings.wolis ?? []).length)],
    ['sv2-botapi', 'Bot API', ''],
    ['sv2-data', 'Data', ''],
  ];

  return (
    <div className="settings-page sv2">
      <div className="sv2-head">
        <h1>Settings</h1>
        <span className="sv2-subtitle">{TEAM_SETTINGS_SHARED_TEXT}</span>
        <span className="sv2-spacer" />
        <span className="sv2-saved" role="status">
          {savedLine}
        </span>
      </div>

      {/* This device's own settings from before team sync, when they differed
          from the team copy it received (Phase 1.1) — the way back if the
          wrong device seeded the team first. Same notice on the phone. */}
      {teamSync?.backup && (
        <section className="sv2-card sv2-backup-notice">
          <div className="sv2-card-head">
            <h3>Earlier settings on this device</h3>
            <span>{BACKUP_NOTICE_TEXT}</span>
          </div>
          <div className="sv2-bot-actions">
            <button
              className="sv2-btn"
              onClick={() => {
                teamSync.adoptBackup();
                toast("This device's earlier settings are now the team's settings.");
              }}
            >
              Use this device's earlier settings for the team
            </button>
            <button className="sv2-btn" onClick={() => teamSync.discardBackup()}>
              Discard
            </button>
          </div>
        </section>
      )}

      <div className="sv2-grid">
        <aside className="sv2-nav">
          {navItems.map(([id, label, count]) => (
            <a key={id} href={`#${id}`}>
              <span>{label}</span>
              {count && <span className="sv2-nav-count">{count}</span>}
            </a>
          ))}
          <div className="sv2-nav-hint">
            Rosters feed the Compose dropdowns and the tag line of every post. Region leads are tagged
            automatically.
          </div>
        </aside>

        <div className="sv2-sections">
          <section id="sv2-rosters" className="sv2-card">
            <div className="sv2-card-head">
              <h3>Rosters</h3>
              <span>Who can post, who always gets tagged, who shows up in Compose.</span>
            </div>
            {ROSTERS.map(([key, label, hint]) => (
              <div key={key} className="sv2-roster-row">
                <div>
                  <div className="sv2-roster-label">{label}</div>
                  <div className="sv2-roster-hint">{hint}</div>
                </div>
                <div className="sv2-roster-chips">
                  <div className="sv2-chip-wrap">
                    {settings[key].map((name) => (
                      <span key={name} className="sv2-chip">
                        <span className="sv2-chip-avatar">{initials(name)}</span>
                        {name}
                        <button
                          aria-label="Remove"
                          title="Remove"
                          onClick={() => removeName(key, label, name)}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                    {adding === key ? (
                      <input
                        type="text"
                        autoFocus
                        placeholder="Full name, Enter to add"
                        value={input}
                        onChange={(e) => setInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commitAdd(key);
                          if (e.key === 'Escape') {
                            setAdding(null);
                            setInput('');
                          }
                        }}
                        onBlur={() => commitAdd(key)}
                      />
                    ) : (
                      <button
                        className="sv2-add"
                        onClick={() => {
                          setAdding(key);
                          setInput('');
                        }}
                      >
                        + Add
                      </button>
                    )}
                  </div>
                  {settings[key].length === 0 && (
                    <div className="sv2-empty-warn">Empty — this dropdown will only offer “none” in Compose.</div>
                  )}
                </div>
              </div>
            ))}
          </section>

          <section id="sv2-leads" className="sv2-card">
            <div className="sv2-card-head">
              <h3>Region leads</h3>
              <span>Tagged automatically on every post in their region — “Near HOU” projects count as HOU.</span>
            </div>
            <div className="sv2-leads">
              {(['HOU', 'DFW'] as Region[]).map((region) => {
                const v = settings.regionLead[region] ?? '';
                const pick = (name: string | null) =>
                  patch({ regionLead: { ...settings.regionLead, [region]: name } });
                return (
                  <div key={region} className="sv2-lead">
                    <span className="sv2-lead-region">{region}</span>
                    <span className="sv2-lead-avatar" style={{ background: v ? '#043d4f' : '#c9d3d6' }}>
                      {v ? initials(v) : '—'}
                    </span>
                    <div className="sv2-lead-pills">
                      {leadPool.map((name) => (
                        <button
                          key={name}
                          className={v === name ? 'on' : ''}
                          onClick={() => pick(name)}
                        >
                          {name}
                        </button>
                      ))}
                      <button className={`none ${!v ? 'on' : ''}`} onClick={() => pick(null)}>
                        No lead
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="sv2-card-foot">
              Pick from fixed tags, authors and designers. Add someone to a roster first if they're missing here.
            </div>
          </section>

          <section id="sv2-phrases" className="sv2-card">
            <div className="sv2-card-head">
              <h3>Default phrases</h3>
              <span>Printed when a feedback box is left empty.</span>
            </div>
            <div className="sv2-phrases">
              <div className="sv2-phrase-inputs" data-autosaved>
                {PHRASES.map(([key, label]) => (
                  <label key={key}>
                    {label} <span className="sv2-arrow">empty →</span>
                    <input
                      type="text"
                      value={settings.defaults[key]}
                      onChange={(e) => patch({ defaults: { ...settings.defaults, [key]: e.target.value } })}
                    />
                  </label>
                ))}
                <div>
                  <button
                    className="sv2-btn"
                    onClick={() => {
                      patch({ defaults: defaultSettings().defaults });
                      toast('Phrases reset.');
                    }}
                  >
                    Reset phrases
                  </button>
                </div>
              </div>
              <div className="sv2-preview">
                <div className="sv2-preview-title">How it reads in Slack</div>
                <div className="sv2-preview-box">
                  {PHRASES.map(([key, label]) => (
                    <div key={key}>
                      • <strong>{label}:</strong> {settings.defaults[key]}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </section>

          <section id="sv2-wolis" className="sv2-card">
            <div className="sv2-card-head">
              <h3>WOLIS catalog</h3>
              <span>
                The work items the team plans jobs from in Compose. Hours are per 2-person crew —
                placeholders until Issam's grading lands. Changes sync to the whole team; existing
                project plans keep the values they were planned with.
              </span>
            </div>
            <div className="sv2-wolis" data-autosaved>
              {(Object.keys(WOLIS_CATEGORIES) as WolisCategory[]).map((cat) => {
                const items = wolis.filter((w) => w.cat === cat);
                return (
                  <div key={cat} className="sv2-wolis-group">
                    <div className="sv2-wolis-cat">
                      <span className={`sv2-wolis-dot cat-${cat}`} aria-hidden />
                      {WOLIS_CATEGORIES[cat]}
                      <span className="sv2-wolis-count">{items.length}</span>
                    </div>
                    {items.map((item) => (
                      <div key={item.id} className="sv2-wolis-row">
                        <input
                          type="text"
                          aria-label="Item name"
                          value={item.name}
                          onChange={(e) => editWolis(item.id, { name: e.target.value })}
                        />
                        <input
                          type="number"
                          aria-label="Assumed hours"
                          min={0.25}
                          step={0.25}
                          value={item.hours}
                          onChange={(e) => {
                            const v = parseFloat(e.target.value);
                            if (v > 0) editWolis(item.id, { hours: v });
                          }}
                        />
                        <span className="sv2-wolis-dur num">{fmtDur(item.hours)}</span>
                        <select
                          aria-label="Difficulty"
                          value={item.diff}
                          onChange={(e) => editWolis(item.id, { diff: e.target.value as WolisItem['diff'] })}
                        >
                          <option value="E">Easy</option>
                          <option value="M">Medium</option>
                          <option value="H">Hard</option>
                        </select>
                        <select
                          aria-label="Category"
                          value={item.cat}
                          onChange={(e) => editWolis(item.id, { cat: e.target.value as WolisCategory })}
                        >
                          {(Object.keys(WOLIS_CATEGORIES) as WolisCategory[]).map((c) => (
                            <option key={c} value={c}>
                              {WOLIS_CATEGORIES[c]}
                            </option>
                          ))}
                        </select>
                        <div className="sv2-wolis-btns">
                          <button aria-label={`Move ${item.name} up`} title="Move up" onClick={() => moveWolis(item, -1)}>
                            ↑
                          </button>
                          <button aria-label={`Move ${item.name} down`} title="Move down" onClick={() => moveWolis(item, 1)}>
                            ↓
                          </button>
                          <button aria-label={`Remove ${item.name}`} title="Remove" onClick={() => removeWolis(item)}>
                            ×
                          </button>
                        </div>
                      </div>
                    ))}
                    {wolisAdding === cat ? (
                      <input
                        className="sv2-wolis-add-input"
                        type="text"
                        autoFocus
                        placeholder="WOLIS item name, Enter to add"
                        value={wolisInput}
                        onChange={(e) => setWolisInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') commitWolisAdd(cat);
                          if (e.key === 'Escape') {
                            setWolisAdding(null);
                            setWolisInput('');
                          }
                        }}
                        onBlur={() => commitWolisAdd(cat)}
                      />
                    ) : (
                      <button
                        className="sv2-add"
                        onClick={() => {
                          setWolisAdding(cat);
                          setWolisInput('');
                        }}
                      >
                        + Add item
                      </button>
                    )}
                  </div>
                );
              })}
              {wolis.length === 0 && (
                <div className="sv2-empty-warn">
                  Empty — the Implementation Plan checklist in Compose will have nothing to offer.
                </div>
              )}
            </div>
          </section>

          <section id="sv2-botapi" className="sv2-card">
            <div className="sv2-card-head">
              <h3>Bot API webhook</h3>
              <span>Push project events to an external bot. Mint per-user tokens in Admin → Users.</span>
            </div>
            {botLoaded === 'loading' && <p className="sv2-roster-hint">Loading…</p>}
            {botLoaded === 'error' && (
              <p className="sv2-roster-hint">Could not load the webhook settings — check the connection and reload.</p>
            )}
            {botLoaded === 'ok' && (
              <div className="sv2-botapi">
                <label className="sv2-bot-toggle">
                  <input type="checkbox" checked={botEnabled} onChange={(e) => setBotEnabled(e.target.checked)} />
                  Enabled
                </label>
                <label>
                  Webhook URL
                  <input
                    type="url"
                    placeholder="https://bot.example.com/hooks/sow"
                    value={botUrl}
                    onChange={(e) => setBotUrl(e.target.value)}
                  />
                </label>
                <label>
                  Webhook secret{' '}
                  <span className="sv2-arrow">{botConfig?.hasSecret ? 'secret is set' : 'no secret set'}</span>
                  <input
                    type="password"
                    autoComplete="new-password"
                    placeholder={botConfig?.hasSecret ? 'Leave blank to keep the current secret' : 'Optional signing secret'}
                    value={botSecret}
                    onChange={(e) => setBotSecret(e.target.value)}
                  />
                </label>
                <div className="sv2-bot-events">
                  <span className="sv2-roster-label">Events</span>
                  {BOT_EVENTS.map(([event, label]) => (
                    <label key={event} className="sv2-bot-event">
                      <input
                        type="checkbox"
                        checked={botEvents.includes(event)}
                        onChange={() => toggleBotEvent(event)}
                      />
                      {label} <code>{event}</code>
                    </label>
                  ))}
                </div>
                <div className="sv2-bot-actions">
                  <button className="sv2-btn" disabled={botSaving} onClick={() => void saveBotConfig()}>
                    {botSaving ? 'Saving…' : 'Save'}
                  </button>
                  <button
                    className="sv2-btn"
                    disabled={botTesting || !botConfig?.webhookUrl}
                    title={botConfig?.webhookUrl ? 'Fires against the saved config' : 'Save a webhook URL first'}
                    onClick={() => void sendTestEvent()}
                  >
                    {botTesting ? 'Sending…' : 'Send test event'}
                  </button>
                </div>
                {/* ?. belt-and-braces: a config from an older/other writer may
                    lack the array even though the type promises it — this line
                    took the whole Admin area down once (2026-12-06). */}
                {botConfig && (botConfig.deliveries?.length ?? 0) > 0 && (
                  <div className="sv2-bot-deliveries">
                    <span className="sv2-roster-label">Recent deliveries</span>
                    <ul>
                      {botConfig.deliveries.map((d) => (
                        <li key={d.id} className={d.ok ? 'ok' : 'fail'}>
                          <span className="sv2-bot-delivery-time">{new Date(d.at).toLocaleString()}</span>
                          <span className="sv2-bot-delivery-event">{d.event}</span>
                          <span className="sv2-bot-delivery-status">{d.ok ? `✓ ${d.status}` : d.status ? `✗ ${d.status}` : '✗ no response'}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </section>

          <section id="sv2-data" className="sv2-card">
            <div className="sv2-card-head">
              <h3>Data</h3>
              <span>History, AHJ boards and these settings sync to the team automatically. JSON is an offline backup.</span>
            </div>
            <div className="sv2-data-row">
              <div>
                <div className="sv2-data-label">Export all</div>
                <div className="sv2-data-hint">Records, AHJ boards and the team's settings as one JSON file.</div>
              </div>
              <button className="sv2-btn" onClick={() => downloadExport(settings, records, ahjs)}>
                Export
              </button>
            </div>
            <div className="sv2-data-row">
              <div>
                <div className="sv2-data-label">Import</div>
                <div className="sv2-data-hint">
                  Merge a teammate's backup — newer edits win, nothing is overwritten blindly. Settings in the file
                  become the team's settings.
                </div>
              </div>
              <button className="sv2-btn" onClick={() => importInput.current?.click()}>
                Choose file…
              </button>
            </div>
            <div className="sv2-data-row">
              <div>
                <div className="sv2-data-label">Reset settings to defaults</div>
                <div className="sv2-data-hint">
                  Rosters, leads and phrases go back to the seeded values for the <b>whole team</b>, on every
                  device. Records are untouched.
                </div>
              </div>
              {/* Two steps since 2026-12-18: settings are the TEAM's now, so a
                  reset changes every device, not just this one. */}
              {!resetArmed ? (
                <button className="sv2-btn" onClick={() => setResetArmed(true)}>
                  Reset
                </button>
              ) : (
                <>
                  <span className="sv2-armed">Reset the team's settings for everyone?</span>
                  <button className="sv2-btn" onClick={() => setResetArmed(false)}>
                    Cancel
                  </button>
                  <button
                    className="sv2-btn danger-solid"
                    onClick={() => {
                      const snapshot = settings;
                      const d = defaultSettings();
                      setSettings({ ...d, lastAuthor: settings.lastAuthor });
                      setResetArmed(false);
                      toast('Team settings reset to defaults.', { label: 'Undo', fn: () => setSettings(snapshot) });
                    }}
                  >
                    Yes, reset
                  </button>
                </>
              )}
            </div>
            <div className="sv2-data-row sv2-danger-row">
              <div>
                <div className="sv2-data-label danger">Clear all records</div>
                <div className="sv2-data-hint">
                  Tombstones every draft and posted record for the <b>whole team</b>. AHJ boards stay.
                </div>
              </div>
              {!clearArmed ? (
                <button className="sv2-btn danger" onClick={() => setClearArmed(true)}>
                  Clear all…
                </button>
              ) : (
                <>
                  <span className="sv2-armed">
                    Really clear <b>{liveCount}</b> records for everyone?
                  </span>
                  <button className="sv2-btn" onClick={() => setClearArmed(false)}>
                    Cancel
                  </button>
                  <button
                    className="sv2-btn danger-solid"
                    onClick={() => {
                      // Tombstone instead of hard-delete so the clear also syncs
                      // to the shared team history (otherwise records resurrect).
                      const now = new Date().toISOString();
                      setRecords(records.map((r) => ({ ...r, deletedAt: now, updatedAt: now })));
                      setClearArmed(false);
                      toast('All records cleared (for the whole team).');
                    }}
                  >
                    Yes, clear
                  </button>
                </>
              )}
            </div>
            <input
              ref={importInput}
              type="file"
              accept="application/json"
              style={{ display: 'none' }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) {
                  void readImportFile(f, records, true, ahjs)
                    .then((result) => {
                      setRecords(result.records);
                      setAhjs(result.ahjs);
                      if (result.settings) setSettings(result.settings);
                      toast(result.summary);
                    })
                    .catch((err: Error) => toast(err.message));
                }
                e.target.value = '';
              }}
            />
          </section>
        </div>
      </div>
    </div>
  );
}
