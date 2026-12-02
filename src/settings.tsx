import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  Check, CloudUpload, Eye, EyeOff, HardDrive,
  Keyboard, LoaderCircle, Monitor, Moon, Palette as PaletteIcon, RefreshCw, Sun,
} from 'lucide-react';
import { desktop, mac, modifier, native, windowsNative } from './desktop';
import { releasesUrl, type DesktopUpdate } from './desktop-update';
import { UpdateActions } from './update-prompt';
import { exampleSession } from './examples';
import { CopyIcon, EditIcon, RevealIcon } from './icons';
import { formatMessage, formatNumber, isLocale, languages, t, type MessageKey } from './i18n';
import {
  customPresets, defaultImageBedConfig, flushImageBedConfig, imageHostProblems, previewImageTarget, testImageBedConfig,
  type CustomUploadMode, type HostField, type ImageBedConfig, type ImageBedProvider,
} from './image-bed';
import { BackupSettings } from './backup-settings';
import { shortcutGroups } from './shell-commands';
import { confirmsUpload, setConfirmsUpload } from './upload-confirm';
import { problem, type BackupResult, type Vault, type VaultStats } from './types';
import { IconButton, Modal } from './ui';
import { StyleControls, ToggleRow } from './style-controls';
import { useSettings } from './use-settings';
import { version as buildVersion } from '../package.json';
import appIcon from '../src-tauri/icons/128x128@2x.png';

export { useSettings };

const modes = [['light', 'settings.light', Sun], ['dark', 'settings.dark', Moon], ['system', 'settings.systemTheme', Monitor]] as const;
const sections = [
  ['appearance', 'settings.appearance', PaletteIcon],
  ['editor', 'settings.editor', EditIcon],
  ['imageBed', 'settings.imageHosting', CloudUpload],
  ['storage', 'settings.storageBackup', HardDrive],
  ['shortcuts', 'settings.shortcuts', Keyboard],
  ['updates', 'update.title', RefreshCw],
] as const;
const imageBedProviders: ReadonlyArray<{ id: ImageBedProvider; name: MessageKey; hint: MessageKey }> = [
  { id: 'local', name: 'settings.localLibrary', hint: 'settings.localLibraryHint' },
  { id: 'picgo', name: 'settings.picgoProvider', hint: 'settings.picgoProviderHint' },
  { id: 's3', name: 'settings.s3Provider', hint: 'settings.s3ProviderHint' },
  { id: 'github', name: 'settings.githubProvider', hint: 'settings.githubProviderHint' },
  { id: 'custom', name: 'settings.customProvider', hint: 'settings.customProviderHint' },
];

function formatBytes(bytes: number) {
  const power = bytes < 1024 ? 0 : bytes < 1024 ** 2 ? 1 : bytes < 1024 ** 3 ? 2 : 3;
  const unit = ['byte', 'kilobyte', 'megabyte', 'gigabyte'][power];
  const digits = Math.min(power, 2);
  return formatNumber(bytes / 1024 ** power, { style: 'unit', unit, minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** A short question shown in place, before something that cannot be undone from here. */
function InlineConfirm({ text, action, busy, onCancel, onConfirm, children }: {
  text: string; action: string; busy?: boolean; onCancel(): void; onConfirm(): void; children?: ReactNode;
}) {
  return <div className="settings-confirm" role="alertdialog" aria-label={text}>
    <strong>{text}</strong>
    {children}
    <div className="settings-actions">
      <button type="button" className="button" disabled={busy} onClick={onCancel}>{t('common.cancel')}</button>
      <button type="button" className="button destructive" disabled={busy} onClick={onConfirm}>
        {busy && <LoaderCircle size={14} className="spin" />}{action}
      </button>
    </div>
  </div>;
}

const emptyJson = (text: string) => !text.trim() || text.replace(/\s+/g, '') === '{}';

export function SettingsDialog({ open, onOpenChange, settings, vault, session, onOpenVault, onOpenRestored, onRevealVault, notify, flush, updater, showUpdateDetails, templates = [] }: {
  open: boolean;
  /** Paths of the notes in the template folder. */
  templates?: string[];
  onOpenChange: (open: boolean) => void;
  settings: ReturnType<typeof useSettings>;
  vault?: Vault | null;
  session?: string;
  onOpenVault?(): void;
  /** Opens a folder a backup was just restored into as the library. */
  onOpenRestored?(path: string): void;
  onRevealVault?(): void;
  updater: DesktopUpdate | null;
  showUpdateDetails: (opener: HTMLButtonElement) => void;
  notify?(message: string): void;
  /** Writes unsaved editor text to disk, so storage tools see the notes as they are now. */
  flush?(): Promise<void>;
}) {
  const [section, setSection] = useState<(typeof sections)[number][0]>('appearance');
  // The pane title draws a rule once its content has scrolled under it.
  const [scrolled, setScrolled] = useState(false);
  const [confirmUpload, setConfirmUpload] = useState(confirmsUpload);
  const selectedSection = useRef<HTMLButtonElement>(null);
  const [stats, setStats] = useState<VaultStats | null>(null);
  const [loadingStats, setLoadingStats] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [storageNote, setStorageNote] = useState('');
  const [showS3Secret, setShowS3Secret] = useState(false);
  const [showGithubToken, setShowGithubToken] = useState(false);
  const [testingUpload, setTestingUpload] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [checkedFields, setCheckedFields] = useState<Partial<Record<HostField, boolean>>>({});
  const [showHeaders, setShowHeaders] = useState(false);
  const [pendingPreset, setPendingPreset] = useState<string | null>(null);
  const [endpointHint, setEndpointHint] = useState<MessageKey>();
  const [confirmReset, setConfirmReset] = useState(false);
  const [orphanScan, setOrphanScan] = useState<{ session: string; paths: string[] } | null>(null);
  const [backup, setBackup] = useState<BackupResult | null>(null);
  const testRun = useRef(0);
  const statsRun = useRef(0);
  const cleanupRun = useRef(0);

  const isExample = !native || !session || session === exampleSession;
  const bed = settings.imageBed;
  const problems = open && section === 'imageBed' ? imageHostProblems(bed) : {};
  function issue(field: HostField) {
    return { field, text: problems[field], visible: !!(checkedFields[field] && problems[field]) };
  }
  function control(field: HostField) {
    const error = issue(field);
    return {
      id: 'host-input-' + field, 'aria-invalid': error.visible || undefined,
      'aria-describedby': error.visible ? 'host-error-' + field : undefined,
      onBlur: () => setCheckedFields(previous => previous[field] ? previous : { ...previous, [field]: true }),
    };
  }
  const orphans = orphanScan?.session === session ? orphanScan?.paths : null;

  // Closing the dialog hides revealed secrets again, drops pending confirmations and
  // writes the image-bed settings out.
  useEffect(() => {
    if (open) return;
    setShowS3Secret(false);
    setShowGithubToken(false);
    setShowHeaders(false);
    setCheckedFields({});
    setPendingPreset(null);
    setConfirmReset(false);
    flushImageBedConfig();
  }, [open]);

  // An answer to a test started before this edit would describe the old configuration.
  function edited() {
    testRun.current++;
    setTestingUpload(false);
    setTestResult(null);
    setConfirmReset(false);
  }

  function patchBed(patch: Partial<ImageBedConfig>) {
    edited();
    settings.setImageBed(prev => ({ ...prev, ...patch }));
  }

  function patchS3(patch: Partial<ImageBedConfig['s3']>) {
    edited();
    settings.setImageBed(prev => ({ ...prev, s3: { ...prev.s3, ...patch } }));
  }

  function patchGithub(patch: Partial<ImageBedConfig['github']>) {
    edited();
    settings.setImageBed(prev => ({ ...prev, github: { ...prev.github, ...patch } }));
  }

  function patchCustom(patch: Partial<ImageBedConfig['custom']>) {
    edited();
    settings.setImageBed(prev => ({ ...prev, custom: { ...prev.custom, ...patch } }));
  }

  const customFilled = !!bed.custom.endpoint.trim() || !emptyJson(bed.custom.headersJson) || !emptyJson(bed.custom.extraFieldsJson);
  const providerFilled = bed.provider === 's3' ? [bed.s3.endpoint, bed.s3.bucket, bed.s3.accessKeyId, bed.s3.secretAccessKey].some(value => value.trim())
    : bed.provider === 'github' ? !!(bed.github.repo.trim() || bed.github.token.trim())
    : bed.provider === 'custom' ? customFilled
    : bed.provider === 'picgo' && bed.picgo.endpoint.trim() !== defaultImageBedConfig().picgo.endpoint;

  function applyPreset(key: string) {
    const preset = customPresets[key];
    if (!preset) return;
    setPendingPreset(null);
    setEndpointHint(preset.endpointHint);
    setCheckedFields({});
    patchCustom(preset.patch);
  }

  function resetCurrentProvider() {
    const fresh = defaultImageBedConfig();
    edited();
    setEndpointHint(undefined);
    setCheckedFields({});
    settings.setImageBed(prev => {
      if (prev.provider === 'picgo') return { ...prev, picgo: fresh.picgo };
      if (prev.provider === 's3') return { ...prev, s3: fresh.s3 };
      if (prev.provider === 'github') return { ...prev, github: fresh.github };
      if (prev.provider === 'custom') return { ...prev, custom: fresh.custom };
      return { ...prev, timestampRename: fresh.timestampRename, nameTemplate: fresh.nameTemplate, fallbackToLocal: fresh.fallbackToLocal };
    });
  }

  async function runTestUpload() {
    const invalid = Object.keys(problems) as HostField[];
    if (invalid.length) {
      setCheckedFields(Object.fromEntries(invalid.map(field => [field, true])));
      document.getElementById('host-input-' + invalid[0])?.focus();
      return;
    }
    const run = ++testRun.current;
    setTestingUpload(true);
    setTestResult(null);
    try {
      const res = await testImageBedConfig(bed);
      // An upload can succeed while the address it returns is private or wrong, and then
      // every image in the notes is broken. Read the address back before calling it a success.
      let unreadable = '';
      try {
        if (!(await desktop.fetchRemoteImage(res.url)).size) unreadable = t('settings.responseWasEmpty');
      } catch (error) {
        unreadable = problem(error).message;
      }
      if (run !== testRun.current) return;
      if (unreadable) {
        setTestResult({
          ok: false,
          text: t('settings.uploadSucceededButReturnedUrlDidNot', { value: unreadable, url: res.url }),
        });
        notify?.(t('settings.uploadSucceededButImageUrlCouldNot'));
        return;
      }
      setTestResult({
        ok: true,
        text: t('settings.testUploadSucceededImageAccessibleAtMs', { value: res.elapsedMs, url: res.url, item: res.filename }),
      });
      notify?.(t('imageHosting.testSucceeded'));
    } catch (error) {
      if (run !== testRun.current) return;
      const msg = problem(error).message;
      setTestResult({ ok: false, text: msg });
      notify?.(msg);
    } finally {
      if (run === testRun.current) setTestingUpload(false);
    }
  }

  const refreshStats = useCallback(async () => {
    const id = session ?? exampleSession;
    // A slow scan of the previous vault must not overwrite the numbers of the current one.
    const run = ++statsRun.current;
    setLoadingStats(true);
    try {
      const next = await desktop.vaultStats(id);
      if (run === statsRun.current) setStats(next);
    } catch (error) {
      if (run === statsRun.current) setStorageNote(problem(error).message);
    } finally {
      if (run === statsRun.current) setLoadingStats(false);
    }
  }, [session]);

  /** Saves the open note first. Resolves a warning when that was not possible. */
  async function saveOpenNote() {
    if (!flush) return '';
    try {
      await flush();
      return '';
    } catch (error) {
      return t('backup.unsavedWarning', { detail: problem(error).message });
    }
  }

  useEffect(() => {
    if (!open || section !== 'storage') return;
    setStorageNote('');
    setBackup(null);
    void refreshStats();
  }, [open, section, refreshStats]);

  useLayoutEffect(() => {
    setOrphanScan(null);
    setCleaning(false);
    return () => { cleanupRun.current++; };
  }, [open, section, session]);

  async function runBackup() {
    if (!session || isExample) {
      setStorageNote(t('settings.openLocalLibraryFolderBeforeExportingZip'));
      return;
    }
    setBackingUp(true);
    setStorageNote('');
    setBackup(null);
    setOrphanScan(null);
    try {
      const warning = await saveOpenNote();
      const result = await desktop.backupVault(session);
      if (result) {
        setBackup(result);
        const summary = t('backup.filesSaved', { count: result.files, size: formatBytes(result.bytes), path: result.path });
        setStorageNote([warning, summary].filter(Boolean).join(' '));
        notify?.(result.skipped ? t('backup.completedWithSkipped', { count: result.skipped }) : t('backup.completedZip'));
      } else if (warning) {
        setStorageNote(warning);
      }
    } catch (error) {
      const msg = problem(error).message;
      setStorageNote(msg);
      notify?.(msg);
    } finally {
      setBackingUp(false);
    }
  }

  /** Step one: list what would be removed. Nothing is touched until the list is confirmed. */
  async function reviewCleanup() {
    if (!session || isExample || !stats?.orphanImages) return;
    const run = ++cleanupRun.current;
    setCleaning(true);
    setStorageNote('');
    setBackup(null);
    try {
      await flush?.();
      if (run !== cleanupRun.current) return;
      const found = await desktop.orphanImages(session);
      if (run !== cleanupRun.current) return;
      if (found.length) setOrphanScan({ session, paths: found });
      else {
        setStorageNote(t('settings.noUnreferencedImagesFound'));
        await refreshStats();
      }
    } catch (error) {
      if (run === cleanupRun.current) setStorageNote(problem(error).message);
    } finally {
      if (run === cleanupRun.current) setCleaning(false);
    }
  }

  async function runCleanup() {
    if (!orphanScan || orphanScan.session !== session || isExample) return;
    const run = ++cleanupRun.current;
    const { paths } = orphanScan;
    setCleaning(true);
    setStorageNote('');
    try {
      await flush?.();
      if (run !== cleanupRun.current) return;
      const count = await desktop.cleanOrphanImages(orphanScan.session, paths);
      if (run !== cleanupRun.current) return;
      const kept = paths.length - count;
      const msg = [
        count ? t('backup.imagesTrashed', { count }) : t('backup.noImagesTrashed'),
        kept ? t('backup.imagesKept', { count: kept }) : '',
      ].filter(Boolean).join(' ');
      setOrphanScan(null);
      setStorageNote(msg);
      notify?.(msg);
      await refreshStats();
    } catch (error) {
      if (run === cleanupRun.current) {
        const msg = problem(error).message;
        setStorageNote(msg);
        notify?.(msg);
      }
    } finally {
      if (run === cleanupRun.current) setCleaning(false);
    }
  }

  const vaultPathText = stats?.path ?? vault?.path ?? (isExample ? t('settings.exampleMemory') : t('settings.notLoaded'));
  const previewPath = previewImageTarget(bed);
  const sectionTitle = t(sections.find(([id]) => id === section)![1]);
  const provider = imageBedProviders.find(item => item.id === bed.provider);

  return <Modal open={open} onOpenChange={next => { if (!updater?.installing) onOpenChange(next); }} closeDisabled={updater?.installing}
    title={t('settings.title')} className="settings-modal" onOpenAutoFocus={event => {
    if (!selectedSection.current) return;
    event.preventDefault();
    selectedSection.current.focus();
  }}>
    <div className="settings-layout">
      <nav className="settings-nav" aria-label={t('settings.categories')}>
        {sections.map(([id, label, Icon]) => {
          const version = id === 'updates' ? updater?.noticeVersion : undefined;
          return <button type="button" key={id} ref={section === id ? selectedSection : undefined}
            aria-pressed={section === id} aria-controls="settings-content" disabled={updater?.installing}
            data-update-available={!!version || undefined} aria-description={version ? t('update.available', { version }) : undefined}
            onClick={() => { setSection(id); setScrolled(false); }}><Icon /><span>{t(label)}</span></button>;
        })}
      </nav>
      <div id="settings-content" className="settings-content" data-scrolled={scrolled || undefined}>
        <h3 className="settings-pane-title">{sectionTitle}</h3>
        {/* Keyed by section, so every pane opens at its top. */}
        <div key={section} className="settings-scroll" onScroll={event => setScrolled(event.currentTarget.scrollTop > 0)}>
          <div className="settings-content-inner">
            {section === 'appearance' && <div className="mac-group">
              <div className="mac-row appearance-theme">
                <span className="mac-row-label">{t('settings.theme')}</span>
                <div className={windowsNative ? 'windows-theme-options' : 'settings-options'} role="radiogroup" aria-label={t('settings.theme')}
                  style={{ '--seg-index': Math.max(0, modes.findIndex(([value]) => value === settings.theme)), '--seg-count': modes.length } as CSSProperties}>
                  {modes.map(([value, label, Icon]) => <label key={value}>
                    <input type="radio" className="sr-only" name="appearance" checked={settings.theme === value}
                      onChange={() => settings.setTheme(value)} />
                    <span>{windowsNative && <span className="theme-preview" aria-hidden="true">
                      <i data-scheme={value === 'dark' ? 'dark' : 'light'} />
                      {value === 'system' && <i data-scheme="dark" />}
                    </span>}<Icon />{t(label)}</span>
                  </label>)}
                </div>
              </div>
              <label className="mac-row">
                <span className="mac-row-label">{t('settings.interfaceLanguage')}</span>
                <select className="mac-row-input" value={settings.locale} onChange={event => {
                  const next = event.currentTarget.value;
                  if (isLocale(next)) void settings.setLocale(next).catch(error => notify?.(problem(error).message));
                }}>
                  {Object.entries(languages).map(([id, name]) => <option key={id} value={id} lang={id}>{name}</option>)}
                </select>
              </label>
            </div>}
            {section === 'editor' && <>
              <div className="mac-group">
                <ToggleRow label={t('settings.formatBar')} checked={settings.showFormatBar} onChange={settings.setShowFormatBar} />
              </div>
              <h4 className="mac-section-title">{t('settings.pageStyle')}</h4>
              <StyleControls settings={settings} name="settings" />
              <h4 className="mac-section-title">{t('settings.dailyTemplates')}</h4>
              <div className="mac-group">
                <label className="mac-row">
                  <span className="mac-row-label">{t('settings.dailyFolder')}<small>{t('settings.openTodayShortcut', { shortcut: modifier + ' ⇧ D' })}</small></span>
                  <input className="mac-row-input" type="text" value={settings.dailyFolder} placeholder="日记" maxLength={120}
                    onChange={event => settings.setDailyFolder(event.target.value.replace(/^\/+/, ''))} />
                </label>
                <label className="mac-row">
                  <span className="mac-row-label">{t('settings.templateFolder')}</span>
                  <input className="mac-row-input" type="text" value={settings.templateFolder} placeholder="模板" maxLength={120}
                    onChange={event => settings.setTemplateFolder(event.target.value.replace(/^\/+/, ''))} />
                </label>
                <label className="mac-row">
                  <span className="mac-row-label">{t('settings.dailyTemplate')}<small>{t('settings.supportedVariables', { variables: '{{title}} {{date}} {{time}}' })}</small></span>
                  <select className="mac-row-input" value={settings.dailyTemplate} onChange={event => settings.setDailyTemplate(event.target.value)}>
                    <option value="">{t('settings.noTemplate')}</option>
                    {settings.dailyTemplate && !templates.includes(settings.dailyTemplate) &&
                      <option value={settings.dailyTemplate}>{t('settings.missingTemplate', { path: settings.dailyTemplate })}</option>}
                    {templates.map(path => <option key={path} value={path}>{path}</option>)}
                  </select>
                </label>
              </div>
            </>}
            {section === 'imageBed' && <div className="settings-image-bed">
              <h4 className="mac-section-title">{t('settings.imageStorage')}</h4>
              <div className="mac-group" role="radiogroup" aria-label={t('settings.imageStorage')}>
                {imageBedProviders.map(item => (
                  <button type="button" key={item.id} className="mac-row settings-choice"
                    role="radio" aria-checked={bed.provider === item.id}
                    onClick={() => { if (bed.provider !== item.id) setCheckedFields({}); patchBed({ provider: item.id }); }}>
                    <span className="mac-row-label">{t(item.name)}<small>{t(item.hint)}</small></span>
                    <Check className="settings-choice-check" aria-hidden="true" />
                  </button>
                ))}
              </div>

              <div className="mac-group settings-form">
                <ToggleRow label={t('settings.useTimestampsInFileNamesPreventCollisions')} checked={bed.timestampRename}
                  onChange={timestampRename => patchBed({ timestampRename })} />
                {bed.timestampRename && <Field label={t('settings.namingTemplate')}
                  hint={t('settings.supportedVariables', { variables: '{year} {month} {day} {timestamp} {rand} {name}' })}>
                  <input className="mac-row-input" type="text" value={bed.nameTemplate} placeholder="{timestamp}-{rand}"
                    onChange={event => patchBed({ nameTemplate: event.target.value })} />
                </Field>}
                <div className="mac-row">
                  <span className="mac-row-label">{t('settings.pathPreview')}</span>
                  <code className="settings-path settings-path-value">{previewPath}</code>
                </div>
                {bed.provider !== 'local' && <ToggleRow label={t('settings.askBeforeUploadingPastedOrDroppedImages')} checked={confirmUpload}
                  onChange={checked => { setConfirmsUpload(checked); setConfirmUpload(checked); }} />}
                {bed.provider !== 'local' && <ToggleRow label={t('settings.saveLocalAssetsIfUploadFails')} checked={bed.fallbackToLocal}
                  onChange={fallbackToLocal => patchBed({ fallbackToLocal })} />}
              </div>

              {bed.provider === 'local' && <p className="settings-note-tip">
                {formatMessage('settings.localImageStorage', { assets: <code key="assets">assets/</code> })}
              </p>}

              {bed.provider !== 'local' && provider && <h4 className="mac-section-title">{t(provider.name)}</h4>}

              {bed.provider === 'picgo' && <>
                <div className="mac-group settings-form">
                  <Field issue={issue('endpoint')} label={t('settings.picgoServerUrl')}>
                    <input {...control('endpoint')} className="mac-row-input" type="url" value={bed.picgo.endpoint} placeholder="http://127.0.0.1:36677/upload"
                      onChange={event => patchBed({ picgo: { endpoint: event.currentTarget.value } })} />
                  </Field>
                </div>
                <p className="settings-note-tip">
                  {formatMessage('settings.picgoInstructions', { port: <code key="port">36677</code> })}
                </p>
              </>}

              {bed.provider === 's3' && <div className="mac-group settings-form">
                <Field issue={issue('endpoint')} label={t('imageHosting.endpoint')}>
                  <input {...control('endpoint')} className="mac-row-input" type="text" value={bed.s3.endpoint} placeholder="https://xxx.r2.cloudflarestorage.com"
                    onChange={event => patchS3({ endpoint: event.target.value })} />
                </Field>
                <Field issue={issue('bucket')} label={t('settings.bucketName')}>
                  <input {...control('bucket')} className="mac-row-input" type="text" value={bed.s3.bucket} placeholder="my-notes-images"
                    onChange={event => patchS3({ bucket: event.target.value })} />
                </Field>
                <Field label={t('settings.region')}>
                  <input className="mac-row-input" type="text" value={bed.s3.region} placeholder={t('settings.autoOrUsEast1')}
                    onChange={event => patchS3({ region: event.target.value })} />
                </Field>
                <Field label={t('settings.pathPrefix')}>
                  <input className="mac-row-input" type="text" value={bed.s3.pathPrefix} placeholder="nolora/{year}/{month}"
                    onChange={event => patchS3({ pathPrefix: event.target.value })} />
                </Field>
                <Field issue={issue('accessKeyId')} label="AccessKey ID">
                  <input {...control('accessKeyId')} className="mac-row-input" type="text" value={bed.s3.accessKeyId} placeholder={t('settings.enterAccessKeyId')} autoComplete="off" spellCheck={false}
                    onChange={event => patchS3({ accessKeyId: event.target.value })} />
                </Field>
                <Field issue={issue('secretAccessKey')} label="SecretAccessKey">
                  <div className="settings-secret-input">
                    <input {...control('secretAccessKey')} className="mac-row-input" type={showS3Secret ? 'text' : 'password'} value={bed.s3.secretAccessKey} placeholder={t('settings.enterSecretAccessKey')} autoComplete="off" spellCheck={false}
                      onChange={event => patchS3({ secretAccessKey: event.target.value })} />
                    <button type="button" aria-label={showS3Secret ? t('settings.hideSecretKey') : t('settings.showSecretKey')} onClick={() => setShowS3Secret(v => !v)}>
                      {showS3Secret ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                  </div>
                </Field>
                <Field label={t('settings.customPublicDomainOrCdnOptional')}>
                  <input className="mac-row-input" type="url" value={bed.s3.customDomain} placeholder="https://img.example.com"
                    onChange={event => patchS3({ customDomain: event.target.value })} />
                </Field>
                <ToggleRow label={t('settings.usePathStyleUrlsRecommendedForMinio')} checked={bed.s3.forcePathStyle}
                  onChange={forcePathStyle => patchS3({ forcePathStyle })} />
              </div>}

              {bed.provider === 'github' && <div className="mac-group settings-form">
                <Field issue={issue('repo')} label={t('settings.repositoryOwnerRepo')}>
                  <input {...control('repo')} className="mac-row-input" type="text" value={bed.github.repo} placeholder="username/note-images"
                    onChange={event => patchGithub({ repo: event.target.value })} />
                </Field>
                <Field label={t('settings.branch')}>
                  <input className="mac-row-input" type="text" value={bed.github.branch} placeholder="main"
                    onChange={event => patchGithub({ branch: event.target.value })} />
                </Field>
                <Field label={t('settings.storagePathPrefix')}>
                  <input className="mac-row-input" type="text" value={bed.github.pathPrefix} placeholder="images/{year}/{month}"
                    onChange={event => patchGithub({ pathPrefix: event.target.value })} />
                </Field>
                <Field issue={issue('token')} label={t('imageHosting.personalAccessToken')}>
                  <div className="settings-secret-input">
                    <input {...control('token')} className="mac-row-input" type={showGithubToken ? 'text' : 'password'} value={bed.github.token} placeholder="ghp_... / github_pat_..." autoComplete="off" spellCheck={false}
                      onChange={event => patchGithub({ token: event.target.value })} />
                    <button type="button" aria-label={showGithubToken ? t('settings.hideToken') : t('settings.showToken')} onClick={() => setShowGithubToken(v => !v)}>
                      {showGithubToken ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                  </div>
                </Field>
                <Field label={t('settings.customCdnDomainOptional')}>
                  <input className="mac-row-input" type="url" value={bed.github.customDomain} placeholder="https://cdn.jsdelivr.net/gh/user/repo@main"
                    onChange={event => patchGithub({ customDomain: event.target.value })} />
                </Field>
              </div>}

              {bed.provider === 'custom' && <>
                {pendingPreset && customPresets[pendingPreset] && <InlineConfirm
                  text={t('settings.applyPresetReplaceUrlRequestHeadersAnd', { label: customPresets[pendingPreset].label })}
                  action={t('settings.replace')} onCancel={() => setPendingPreset(null)} onConfirm={() => applyPreset(pendingPreset)} />}
                <div className="mac-group settings-form">
                  <div className="mac-row settings-presets">
                    <span className="mac-row-label">{t('settings.presets')}</span>
                    <span className="mac-row-actions">
                      {Object.entries(customPresets).map(([key, preset]) => (
                        <button type="button" key={key} className="button"
                          onClick={() => { if (customFilled) setPendingPreset(key); else applyPreset(key); }}>
                          {preset.label}
                        </button>
                      ))}
                    </span>
                  </div>
                  <Field issue={issue('endpoint')} label={t('settings.uploadApiUrl')}>
                    <input {...control('endpoint')} className="mac-row-input" type="url" value={bed.custom.endpoint} placeholder={endpointHint ? t(endpointHint) : 'https://api.example.com/upload'}
                      onChange={event => patchCustom({ endpoint: event.target.value })} />
                  </Field>
                  <Field label={t('settings.requestMethod')}>
                    <select className="mac-row-input" value={bed.custom.method}
                      onChange={event => patchCustom({ method: event.target.value === 'PUT' ? 'PUT' : 'POST' })}>
                      <option value="POST">POST</option>
                      <option value="PUT">PUT</option>
                    </select>
                  </Field>
                  <Field label={t('settings.uploadFormat')}>
                    <select className="mac-row-input" value={bed.custom.uploadMode}
                      onChange={event => patchCustom({ uploadMode: event.target.value as CustomUploadMode })}>
                      <option value="multipart">multipart/form-data</option>
                      <option value="binary">{t('settings.rawBinaryBody')}</option>
                      <option value="json-base64">JSON Base64</option>
                    </select>
                  </Field>
                  <Field label={t('settings.fileFieldNameFormOrJson')}>
                    <input className="mac-row-input" type="text" value={bed.custom.fileField} placeholder="file"
                      onChange={event => patchCustom({ fileField: event.target.value })} />
                  </Field>
                  <Field label={t('settings.imageUrlInResponseJsonPath')}>
                    <input className="mac-row-input" type="text" value={bed.custom.responseUrlPath} placeholder="data.links.url"
                      onChange={event => patchCustom({ responseUrlPath: event.target.value })} />
                  </Field>
                  <Field issue={issue('headersJson')} stack label={<>{t('settings.customRequestHeadersJson')}
                    {!emptyJson(bed.custom.headersJson) && <button type="button" className="text-button settings-reveal"
                      aria-pressed={showHeaders} onClick={event => { event.preventDefault(); setShowHeaders(value => !value); }}>
                      {showHeaders ? <EyeOff size={12} /> : <Eye size={12} />}{showHeaders ? t('settings.hide') : t('common.show')}
                    </button>}</>}>
                    {/* Request headers usually carry the token, so they are masked like the other secrets. */}
                    <textarea {...control('headersJson')} rows={3} spellCheck={false} autoComplete="off" value={bed.custom.headersJson} placeholder='{"Authorization": "Bearer ..."}'
                      className={'mac-row-input' + (!showHeaders && !emptyJson(bed.custom.headersJson) ? ' is-masked' : '')}
                      onChange={event => patchCustom({ headersJson: event.target.value })} />
                  </Field>
                  <Field issue={issue('extraFieldsJson')} stack label={t('settings.extraFormOrJsonFields')}>
                    <textarea {...control('extraFieldsJson')} className="mac-row-input" rows={3} spellCheck={false} value={bed.custom.extraFieldsJson} placeholder="{}"
                      onChange={event => patchCustom({ extraFieldsJson: event.target.value })} />
                  </Field>
                  <Field stack label={t('settings.customUrlPrefixForRelativePathsOptional')}>
                    <input className="mac-row-input" type="url" value={bed.custom.urlPrefix} placeholder="https://img.example.com"
                      onChange={event => patchCustom({ urlPrefix: event.target.value })} />
                  </Field>
                </div>
              </>}

              {bed.provider !== 'local' && <div className="settings-actions">
                <button type="button" className="button" disabled={testingUpload}
                  onClick={() => { if (providerFilled) setConfirmReset(true); else resetCurrentProvider(); }}>
                  {t('imageHosting.reset')}
                </button>
                <button type="button" className="button primary" disabled={testingUpload} onClick={() => void runTestUpload()}>
                  {testingUpload && <LoaderCircle size={14} className="spin" />}
                  {t('imageHosting.test')}
                </button>
              </div>}
              {confirmReset && bed.provider !== 'local' && <InlineConfirm text={t('settings.restoringDefaultsClearsUrlAndCredentialsFor')}
                action={t('settings.clearAndRestore')} onCancel={() => setConfirmReset(false)} onConfirm={resetCurrentProvider} />}
              {testResult && <p className={'settings-test-result ' + (testResult.ok ? 'is-ok' : 'is-error')} role="status">
                {testResult.text}
              </p>}
            </div>}
            {section === 'storage' && <>
              <h4 className="mac-section-title">{vault?.name ? t('settings.currentLibraryName', {
                name: isExample ? t('library.example') : vault.name,
              }) : t('settings.currentLibrary')}</h4>
              <div className="mac-group">
                <div className="mac-row">
                  <code className="settings-path" title={vaultPathText}>{vaultPathText}</code>
                  <span className="mac-row-actions">
                    {stats?.path && !isExample && <>
                      <IconButton label={t('common.copyPath')} onClick={() => {
                        void desktop.copyText(stats.path).then(() => notify?.(t('settings.libraryPathCopied')));
                      }}><CopyIcon size={14} /></IconButton>
                      {onRevealVault && <IconButton label={mac ? t('settings.showInFinder') : t('settings.openFolder')} onClick={onRevealVault}>
                        <RevealIcon size={14} />
                      </IconButton>}
                    </>}
                    {onOpenVault && <button type="button" className="button" onClick={onOpenVault}>{t('settings.changeFolder')}</button>}
                  </span>
                </div>
              </div>
              <p className="settings-note-tip">
                {formatMessage('settings.libraryStorage', { extension: <code key="extension">.md</code>, assets: <code key="assets">assets/</code> })}
              </p>

              <h4 className="mac-section-title">{t('settings.storageUsage')}{loadingStats && <LoaderCircle size={12} className="spin" />}</h4>
              <dl className="mac-group settings-stats">
                <div><dt>{t('backup.notes')}</dt><dd>{stats ? formatNumber(stats.notes) : '—'}</dd></div>
                <div><dt>{t('common.folder')}</dt><dd>{stats ? formatNumber(stats.folders) : '—'}</dd></div>
                <div><dt>{t('backup.images')}</dt><dd>{stats ? formatNumber(stats.images) : '—'}</dd></div>
                <div><dt>{t('settings.totalSize')}</dt><dd>{stats ? formatBytes(stats.totalBytes) : '—'}</dd></div>
              </dl>
              {!!stats?.leftovers && <p className="settings-note-tip">{t('backup.leftoverFiles', { count: stats.leftovers })}</p>}

              <h4 className="mac-section-title">{t('settings.backupAndImageCleanup')}</h4>
              <div className="mac-group">
                <div className="mac-row">
                  <span className="mac-row-label">{t('backup.exportLibrary')}</span>
                  <button type="button" className="button" disabled={backingUp || isExample} onClick={() => void runBackup()}>
                    {backingUp && <LoaderCircle size={14} className="spin" />}{t('common.export')}
                  </button>
                </div>
                <div className="mac-row">
                  <span className="mac-row-label">{t('backup.orphanImages')}</span>
                  <span className="mac-row-actions">
                    <span className="mac-row-value">{stats ? formatNumber(stats.orphanImages) : '—'}</span>
                    <button type="button" className="button" disabled={cleaning || backingUp || isExample || !stats?.orphanImages || !!orphans}
                      onClick={() => void reviewCleanup()}>
                      {cleaning && !orphans && <LoaderCircle size={14} className="spin" />}{t('backup.reviewOrphans')}
                    </button>
                  </span>
                </div>
              </div>
              {orphans && <InlineConfirm text={t('backup.confirmTrashImages', { count: orphans.length })} action={t('note.trash')} busy={cleaning}
                onCancel={() => setOrphanScan(null)} onConfirm={() => void runCleanup()}>
                <p className="settings-note-tip">{t('settings.theseImagesUnusedByNotesAndRecoverable')}</p>
                <ul className="settings-confirm-list">
                  {orphans.map(path => <li key={path}><code title={path}>{path}</code></li>)}
                </ul>
              </InlineConfirm>}
              {storageNote && <p className="settings-storage-status" role="status">{storageNote}</p>}
              {backup && backup.skipped > 0 && <details className="settings-skipped">
                <summary>{t('backup.skippedItems', { count: backup.skipped })}</summary>
                <p className="settings-note-tip">{formatMessage('backup.excludedTypes', { dependencies: <code key="dependencies">node_modules</code> })}</p>
                <ul className="settings-confirm-list">
                  {backup.skippedPaths.map(path => <li key={path}><code title={path}>{path}</code></li>)}
                  {backup.skipped > backup.skippedPaths.length && <li>{t('backup.moreSkippedItems', { count: backup.skipped - backup.skippedPaths.length })}</li>}
                </ul>
              </details>}
              {vault && session && !isExample && <BackupSettings key={session} vault={vault} session={session} disabled={!native}
                flush={flush ?? (() => Promise.resolve())} notify={notify} onOpenRestored={onOpenRestored} />}
            </>}
            {section === 'shortcuts' && shortcutGroups().map(group => <section key={group.name} className="settings-shortcut-group">
              <h4 className="mac-section-title">{group.name}</h4>
              <dl className="settings-shortcuts mac-group">
                {group.items.map(([label, keys]) => <div key={label} className="mac-row">
                  <dt>{label}</dt>
                  <dd><kbd>{keys}</kbd></dd>
                </div>)}
              </dl>
            </section>)}
            {section === 'updates' && <SoftwareUpdates updater={updater} showDetails={showUpdateDetails} />}
          </div>
        </div>
      </div>
    </div>
  </Modal>;
}

/** A labelled control on one row. `stack` puts the control under its label, for values that need the full width. */
function Field({ label, hint, stack, issue, children }: {
  label: ReactNode; hint?: string; stack?: boolean; issue?: { field: HostField; text?: string; visible: boolean }; children: ReactNode;
}) {
  return <><label className={stack ? 'mac-row mac-row-stack' : 'mac-row'} htmlFor={issue && 'host-input-' + issue.field}>
    <span className="mac-row-label">{label}{hint && <small>{hint}</small>}</span>
    {children}
  </label>{issue?.text && <p id={'host-error-' + issue.field} className="settings-field-error" role={issue.visible ? 'alert' : undefined}
    aria-hidden={issue.visible ? undefined : true}>{issue.text}</p>}</>;
}

function SoftwareUpdates({ updater, showDetails }: { updater: DesktopUpdate | null; showDetails: (opener: HTMLButtonElement) => void }) {
  const { status = 'idle', version = buildVersion, availableVersion, noticeVersion, installing, manualInstall, progress } = updater ?? {};
  const hasActions = availableVersion && status !== 'checking' && !installing;
  const message = status === 'idle' ? null : status === 'available'
    ? t('update.available', { version: availableVersion })
    : t(`update.${status}`);

  return <div className="mac-group">
    <div className="mac-row settings-update-version">
      <img src={appIcon} alt="" width={40} height={40} draggable={false} />
      <span className="mac-row-label"><strong>Nolora</strong><small>{t('update.currentVersion', { version })}</small></span>
      {updater
        ? <button type="button" className="button" disabled={status === 'checking' || installing} onClick={updater.check}>{t('update.check')}</button>
        : <button type="button" className="button" onClick={() => void desktop.openExternal(releasesUrl).catch(console.error)}>{t('update.viewRelease')}</button>}
    </div>
    {updater && message && <div className="mac-row settings-update-details">
      <div className="settings-update-message">
        <p role={status.endsWith('Failed') ? 'alert' : 'status'}>{message}</p>
        {status === 'downloading' && <progress max={100} value={progress} aria-label={t('update.downloading')} />}
        {manualInstall && hasActions && <p>{t('update.msiLanguage')}</p>}
        {hasActions && <button type="button" className="text-button" aria-haspopup="dialog"
          onClick={event => showDetails(event.currentTarget)}>{t('update.releaseNotes')}</button>}
      </div>
      {hasActions && <div className="mac-row-actions">
        <UpdateActions updater={updater} onLater={noticeVersion ? updater.defer : undefined} />
      </div>}
    </div>}
  </div>;
}
