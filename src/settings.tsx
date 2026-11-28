import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  Archive, CloudUpload, Copy, Eye, EyeOff, FolderOpen, HardDrive,
  Keyboard, LoaderCircle, Monitor, Moon, Palette as PaletteIcon, PencilLine, RotateCcw, Sun, Trash2,
} from 'lucide-react';
import { desktop, mac, modifier, native } from './desktop';
import { exampleSession } from './examples';
import {
  customPresets, defaultImageBedConfig, flushImageBedConfig, previewImageTarget, testImageBedConfig,
  type CustomUploadMode, type ImageBedConfig, type ImageBedProvider,
} from './image-bed';
import { BackupSettings } from './backup-settings';
import { shortcutGroups } from './shell-commands';
import { confirmsUpload, setConfirmsUpload } from './upload-confirm';
import { problem, type BackupResult, type Vault, type VaultStats } from './types';
import { Modal } from './ui';
import { fontSizes, useSettings } from './use-settings';

export { useSettings };

const widths = [['compact', '窄版'], ['standard', '标准'], ['wide', '宽版']] as const;
const spacings = [['compact', '紧凑'], ['standard', '标准'], ['loose', '宽松']] as const;
const families = [['system', '系统默认'], ['serif', '衬线'], ['mono', '等宽']] as const;
const modes = [['light', '浅色', Sun], ['dark', '深色', Moon], ['system', '跟随系统', Monitor]] as const;
const sections = [
  ['appearance', '外观', PaletteIcon],
  ['editor', '编辑', PencilLine],
  ['imageBed', '图床', CloudUpload],
  ['storage', '存储与备份', HardDrive],
  ['shortcuts', '快捷键', Keyboard],
] as const;
const imageBedProviders: ReadonlyArray<{ id: ImageBedProvider; name: string; hint: string }> = [
  { id: 'local', name: '本地笔记库', hint: '无需配置，自动保存到库内 assets/' },
  { id: 'picgo', name: 'PicGo / PicList', hint: '对接本地 PicGo Server，支持全平台图床' },
  { id: 's3', name: 'S3 兼容存储', hint: 'R2 / 阿里云 OSS / 腾讯云 COS / MinIO' },
  { id: 'github', name: 'GitHub 仓库', hint: '上传至 GitHub 并自动生成访问链接' },
  { id: 'custom', name: '自定义 API', hint: 'Lsky Pro / SM.MS / Chevereto / 自建接口' },
];

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** A short question shown in place, before something that cannot be undone from here. */
function InlineConfirm({ text, action, busy, onCancel, onConfirm, children }: {
  text: string; action: string; busy?: boolean; onCancel(): void; onConfirm(): void; children?: ReactNode;
}) {
  return <div className="settings-confirm" role="alertdialog" aria-label={text}>
    <strong>{text}</strong>
    {children}
    <div className="settings-backup-actions">
      <button type="button" className="button" disabled={busy} onClick={onCancel}>取消</button>
      <button type="button" className="button destructive" disabled={busy} onClick={onConfirm}>
        {busy && <LoaderCircle size={14} className="spin" />}{action}
      </button>
    </div>
  </div>;
}

const emptyJson = (text: string) => !text.trim() || text.replace(/\s+/g, '') === '{}';

export function SettingsDialog({ open, onOpenChange, settings, vault, session, onOpenVault, onOpenRestored, onRevealVault, notify, flush, templates = [] }: {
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
  notify?(message: string): void;
  /** Writes unsaved editor text to disk, so storage tools see the notes as they are now. */
  flush?(): Promise<void>;
}) {
  const [section, setSection] = useState<(typeof sections)[number][0]>('appearance');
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
  const [showHeaders, setShowHeaders] = useState(false);
  const [pendingPreset, setPendingPreset] = useState<string | null>(null);
  const [endpointHint, setEndpointHint] = useState('');
  const [confirmReset, setConfirmReset] = useState(false);
  const [orphans, setOrphans] = useState<string[] | null>(null);
  const [backup, setBackup] = useState<BackupResult | null>(null);
  const testRun = useRef(0);
  const statsRun = useRef(0);

  const isExample = !native || !session || session === exampleSession;
  const bed = settings.imageBed;

  // Closing the dialog hides revealed secrets again, drops pending confirmations and
  // writes the image-bed settings out.
  useEffect(() => {
    if (open) return;
    setShowS3Secret(false);
    setShowGithubToken(false);
    setShowHeaders(false);
    setPendingPreset(null);
    setConfirmReset(false);
    setOrphans(null);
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
    setEndpointHint(preset.endpointHint ?? '');
    patchCustom(preset.patch);
  }

  function resetCurrentProvider() {
    const fresh = defaultImageBedConfig();
    edited();
    setEndpointHint('');
    settings.setImageBed(prev => {
      if (prev.provider === 'picgo') return { ...prev, picgo: fresh.picgo };
      if (prev.provider === 's3') return { ...prev, s3: fresh.s3 };
      if (prev.provider === 'github') return { ...prev, github: fresh.github };
      if (prev.provider === 'custom') return { ...prev, custom: fresh.custom };
      return { ...prev, timestampRename: fresh.timestampRename, nameTemplate: fresh.nameTemplate, fallbackToLocal: fresh.fallbackToLocal };
    });
  }

  async function runTestUpload() {
    const run = ++testRun.current;
    setTestingUpload(true);
    setTestResult(null);
    try {
      const res = await testImageBedConfig(bed);
      // An upload can succeed while the address it returns is private or wrong, and then
      // every image in the notes is broken. Read the address back before calling it a success.
      let unreadable = '';
      try {
        if (!(await desktop.fetchRemoteImage(res.url)).size) unreadable = '返回了空内容';
      } catch (error) {
        unreadable = problem(error).message;
      }
      if (run !== testRun.current) return;
      if (unreadable) {
        setTestResult({
          ok: false,
          text: `上传成功，但返回的地址读不到图片（${unreadable}）：${res.url}。笔记里的图片将无法显示，请检查访问域名或存储桶的公开读取权限。`,
        });
        notify?.('图床上传成功，但返回的图片地址无法读取');
        return;
      }
      setTestResult({
        ok: true,
        text: `测试上传成功，返回的地址可以读取（${res.elapsedMs} ms）：${res.url}。测试文件 ${res.filename} 留在了图床上，可自行删除。`,
      });
      notify?.('图床测试上传成功');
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
      return `当前笔记的修改未能保存（${problem(error).message}），以下操作只能看到磁盘上的旧版本。`;
    }
  }

  useEffect(() => {
    if (!open || section !== 'storage') return;
    setStorageNote('');
    setBackup(null);
    setOrphans(null);
    void refreshStats();
  }, [open, section, refreshStats]);

  async function runBackup() {
    if (!session || isExample) {
      setStorageNote('请先打开本地文件夹笔记库后再导出 ZIP 备份');
      return;
    }
    setBackingUp(true);
    setStorageNote('');
    setBackup(null);
    setOrphans(null);
    try {
      const warning = await saveOpenNote();
      const result = await desktop.backupVault(session);
      if (result) {
        setBackup(result);
        setStorageNote(warning + `已备份 ${result.files} 个文件（${formatBytes(result.bytes)}）到 ${result.path}`);
        notify?.(result.skipped ? `已完成 ZIP 备份，有 ${result.skipped} 项未包含` : '已完成笔记库 ZIP 备份');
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
    setCleaning(true);
    setStorageNote('');
    setBackup(null);
    try {
      await flush?.();
      const found = await desktop.orphanImages(session);
      setOrphans(found.length ? found : null);
      if (!found.length) {
        setStorageNote('没有发现未引用的图片');
        await refreshStats();
      }
    } catch (error) {
      setStorageNote(problem(error).message);
    } finally {
      setCleaning(false);
    }
  }

  async function runCleanup() {
    if (!session || isExample || !orphans?.length) return;
    setCleaning(true);
    setStorageNote('');
    try {
      await flush?.();
      const count = await desktop.cleanOrphanImages(session, orphans);
      const kept = orphans.length - count;
      const msg = (count ? `已将 ${count} 张未引用图片移到系统废纸篓` : '没有图片被移走')
        + (kept ? `，${kept} 张在确认期间被重新引用或移走，已保留` : '');
      setOrphans(null);
      setStorageNote(msg);
      notify?.(msg);
      await refreshStats();
    } catch (error) {
      const msg = problem(error).message;
      setStorageNote(msg);
      notify?.(msg);
    } finally {
      setCleaning(false);
    }
  }

  const vaultPathText = stats?.path ?? vault?.path ?? (isExample ? '内置示例笔记库（内存模式）' : '未加载');
  const previewPath = previewImageTarget(bed);

  return <Modal open={open} onOpenChange={onOpenChange} title="设置" className="settings-modal" onOpenAutoFocus={event => {
    if (!selectedSection.current) return;
    event.preventDefault();
    selectedSection.current.focus();
  }}>
    <div className="settings-layout">
      <nav className="settings-nav" aria-label="设置分类">
        {sections.map(([id, label, Icon]) => <button type="button" key={id} ref={section === id ? selectedSection : undefined}
          aria-pressed={section === id} aria-controls="settings-content" onClick={() => setSection(id)}><Icon />{label}</button>)}
      </nav>
      <div id="settings-content" className="settings-content">
        <div key={section} className="settings-content-inner">
          {section === 'appearance' && <>
            <fieldset>
              <legend>显示模式</legend>
              <div className="settings-options" style={{ '--seg-index': Math.max(0, modes.findIndex(([value]) => value === settings.theme)) } as CSSProperties}>
                {modes.map(([value, label, Icon]) => <label key={value}>
                  <input type="radio" className="sr-only" name="appearance" checked={settings.theme === value}
                    onChange={() => settings.setTheme(value)} />
                  <span><Icon />{label}</span>
                </label>)}
              </div>
            </fieldset>
          </>}
          {section === 'editor' && <>
            <label className="settings-toggle">
              显示格式栏
              <input type="checkbox" role="switch" className="sr-only" checked={settings.showFormatBar}
                onChange={event => settings.setShowFormatBar(event.target.checked)} />
              <span aria-hidden="true" />
            </label>
            <fieldset>
              <legend>正文宽度</legend>
              <div className="settings-options" style={{ '--seg-index': Math.max(0, widths.findIndex(([value]) => value === settings.width)) } as CSSProperties}>
                {widths.map(([value, label]) => <label key={value}>
                  <input type="radio" className="sr-only" name="document-width" checked={settings.width === value}
                    onChange={() => settings.setWidth(value)} />
                  <span>{label}</span>
                </label>)}
              </div>
            </fieldset>
            <fieldset>
              <legend>字号</legend>
              <div className="settings-range">
                <input type="range" min={fontSizes.min} max={fontSizes.max} step={0.5} value={settings.fontSize}
                  aria-label="正文字号" aria-valuetext={settings.fontSize + ' 像素'}
                  onChange={event => settings.setFontSize(Number(event.target.value))} />
                <output>{settings.fontSize} px</output>
                {settings.fontSize !== fontSizes.initial && <button type="button" className="text-button"
                  onClick={() => settings.setFontSize(fontSizes.initial)}>恢复默认</button>}
              </div>
            </fieldset>
            <fieldset>
              <legend>行距</legend>
              <div className="settings-options" style={{ '--seg-index': Math.max(0, spacings.findIndex(([value]) => value === settings.lineHeight)) } as CSSProperties}>
                {spacings.map(([value, label]) => <label key={value}>
                  <input type="radio" className="sr-only" name="line-height" checked={settings.lineHeight === value}
                    onChange={() => settings.setLineHeight(value)} />
                  <span>{label}</span>
                </label>)}
              </div>
            </fieldset>
            <fieldset>
              <legend>字体</legend>
              <div className="settings-options" style={{ '--seg-index': Math.max(0, families.findIndex(([value]) => value === settings.fontFamily)) } as CSSProperties}>
                {families.map(([value, label]) => <label key={value}>
                  <input type="radio" className="sr-only" name="font-family" checked={settings.fontFamily === value}
                    onChange={() => settings.setFontFamily(value)} />
                  <span>{label}</span>
                </label>)}
              </div>
            </fieldset>
            <fieldset>
              <legend>日记与模板</legend>
              <div className="settings-field-grid">
                <label className="settings-field">
                  <span>日记文件夹 <small>{modifier} ⇧ D 打开今天的日记</small></span>
                  <input type="text" value={settings.dailyFolder} placeholder="日记" maxLength={120}
                    onChange={event => settings.setDailyFolder(event.target.value.replace(/^\/+/, ''))} />
                </label>
                <label className="settings-field">
                  <span>模板文件夹</span>
                  <input type="text" value={settings.templateFolder} placeholder="模板" maxLength={120}
                    onChange={event => settings.setTemplateFolder(event.target.value.replace(/^\/+/, ''))} />
                </label>
              </div>
              <label className="settings-field settings-field-gap">
                <span>新日记使用的模板 <small>可用变量：{'{{title}} {{date}} {{time}} {{datetime}} {{weekday}}'}</small></span>
                <select value={settings.dailyTemplate} onChange={event => settings.setDailyTemplate(event.target.value)}>
                  <option value="">不使用模板</option>
                  {settings.dailyTemplate && !templates.includes(settings.dailyTemplate) &&
                    <option value={settings.dailyTemplate}>{settings.dailyTemplate}（当前笔记库中没有）</option>}
                  {templates.map(path => <option key={path} value={path}>{path}</option>)}
                </select>
              </label>
            </fieldset>
          </>}
          {section === 'imageBed' && <div className="settings-image-bed">
            <section className="settings-storage-section">
              <div className="settings-storage-head"><strong>图片存储方式</strong></div>
              <div className="image-bed-providers" role="radiogroup" aria-label="图片存储方式">
                {imageBedProviders.map(item => (
                  <button type="button" key={item.id} className="image-bed-card"
                    role="radio" aria-checked={bed.provider === item.id}
                    onClick={() => patchBed({ provider: item.id })}>
                    <strong>{item.name}</strong>
                    <span>{item.hint}</span>
                  </button>
                ))}
              </div>
            </section>

            <section className="settings-storage-section settings-bed-card">
              <label className="settings-toggle">
                自动按时间戳重命名（防止重名冲突）
                <input type="checkbox" role="switch" className="sr-only" checked={bed.timestampRename}
                  onChange={event => patchBed({ timestampRename: event.target.checked })} />
                <span aria-hidden="true" />
              </label>
              {bed.timestampRename && <label className="settings-field">
                <span>命名模板 <small>可用变量：{'{year} {month} {day} {timestamp} {rand} {name}'}</small></span>
                <input type="text" value={bed.nameTemplate} placeholder="{timestamp}-{rand}"
                  onChange={event => patchBed({ nameTemplate: event.target.value })} />
              </label>}
              <div className="settings-preview-chip">
                <span>预览路径</span>
                <code>{previewPath}</code>
              </div>
              {bed.provider !== 'local' && <label className="settings-toggle">
                粘贴或拖入图片时先确认再上传
                <input type="checkbox" role="switch" className="sr-only" checked={confirmUpload}
                  onChange={event => { setConfirmsUpload(event.target.checked); setConfirmUpload(event.target.checked); }} />
                <span aria-hidden="true" />
              </label>}
              {bed.provider !== 'local' && <label className="settings-toggle">
                上传失败时自动回退保存到本地 assets/
                <input type="checkbox" role="switch" className="sr-only" checked={bed.fallbackToLocal}
                  onChange={event => patchBed({ fallbackToLocal: event.target.checked })} />
                <span aria-hidden="true" />
              </label>}
            </section>

            {bed.provider === 'local' && <div className="settings-bed-info">
              未配置远程图床时，粘贴、拖入或挑选的图片会自动按时间戳重命名并存入当前笔记库的 <code>assets/</code> 目录，离线可用且支持一键 ZIP 完整备份。
            </div>}

            {bed.provider === 'picgo' && <section className="settings-storage-section settings-bed-card">
              <label className="settings-field">
                <span>PicGo Server 接口地址</span>
                <input type="url" value={bed.picgo.endpoint} placeholder="http://127.0.0.1:36677/upload"
                  onChange={event => patchBed({ picgo: { endpoint: event.currentTarget.value } })} />
              </label>
              <p className="settings-note-tip">
                在 PicGo 或 PicList 设置中开启「PicGo-Server」（默认端口 <code>36677</code>），即可直接使用你已配置的阿里云 OSS、腾讯云 COS、七牛云、SM.MS 等任意图床。
              </p>
            </section>}

            {bed.provider === 's3' && <section className="settings-storage-section settings-bed-card">
              <div className="settings-field-grid">
                <label className="settings-field">
                  <span>Endpoint</span>
                  <input type="text" value={bed.s3.endpoint} placeholder="https://xxx.r2.cloudflarestorage.com"
                    onChange={event => patchS3({ endpoint: event.target.value })} />
                </label>
                <label className="settings-field">
                  <span>Bucket 名称</span>
                  <input type="text" value={bed.s3.bucket} placeholder="my-notes-images"
                    onChange={event => patchS3({ bucket: event.target.value })} />
                </label>
                <label className="settings-field">
                  <span>Region 区域</span>
                  <input type="text" value={bed.s3.region} placeholder="auto 或 us-east-1"
                    onChange={event => patchS3({ region: event.target.value })} />
                </label>
                <label className="settings-field">
                  <span>路径前缀</span>
                  <input type="text" value={bed.s3.pathPrefix} placeholder="nolora/{year}/{month}"
                    onChange={event => patchS3({ pathPrefix: event.target.value })} />
                </label>
                <label className="settings-field">
                  <span>AccessKey ID</span>
                  <input type="text" value={bed.s3.accessKeyId} placeholder="输入 AccessKey ID" autoComplete="off" spellCheck={false}
                    onChange={event => patchS3({ accessKeyId: event.target.value })} />
                </label>
                <label className="settings-field">
                  <span>SecretAccessKey</span>
                  <div className="settings-secret-input">
                    <input type={showS3Secret ? 'text' : 'password'} value={bed.s3.secretAccessKey} placeholder="输入 SecretAccessKey" autoComplete="off" spellCheck={false}
                      onChange={event => patchS3({ secretAccessKey: event.target.value })} />
                    <button type="button" aria-label={showS3Secret ? '隐藏密钥' : '显示密钥'} onClick={() => setShowS3Secret(v => !v)}>
                      {showS3Secret ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                  </div>
                </label>
              </div>
              <label className="settings-field">
                <span>自定义访问域名 / CDN（可选）</span>
                <input type="url" value={bed.s3.customDomain} placeholder="https://img.example.com"
                  onChange={event => patchS3({ customDomain: event.target.value })} />
              </label>
              <label className="settings-toggle">
                使用 Path-Style 地址格式（MinIO / Cloudflare R2 建议开启）
                <input type="checkbox" role="switch" className="sr-only" checked={bed.s3.forcePathStyle}
                  onChange={event => patchS3({ forcePathStyle: event.target.checked })} />
                <span aria-hidden="true" />
              </label>
            </section>}

            {bed.provider === 'github' && <section className="settings-storage-section settings-bed-card">
              <div className="settings-field-grid">
                <label className="settings-field">
                  <span>仓库（owner/repo）</span>
                  <input type="text" value={bed.github.repo} placeholder="username/note-images"
                    onChange={event => patchGithub({ repo: event.target.value })} />
                </label>
                <label className="settings-field">
                  <span>分支</span>
                  <input type="text" value={bed.github.branch} placeholder="main"
                    onChange={event => patchGithub({ branch: event.target.value })} />
                </label>
                <label className="settings-field">
                  <span>存储路径前缀</span>
                  <input type="text" value={bed.github.pathPrefix} placeholder="images/{year}/{month}"
                    onChange={event => patchGithub({ pathPrefix: event.target.value })} />
                </label>
                <label className="settings-field">
                  <span>Personal Access Token</span>
                  <div className="settings-secret-input">
                    <input type={showGithubToken ? 'text' : 'password'} value={bed.github.token} placeholder="ghp_... / github_pat_..." autoComplete="off" spellCheck={false}
                      onChange={event => patchGithub({ token: event.target.value })} />
                    <button type="button" aria-label={showGithubToken ? '隐藏 Token' : '显示 Token'} onClick={() => setShowGithubToken(v => !v)}>
                      {showGithubToken ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                  </div>
                </label>
              </div>
              <label className="settings-field">
                <span>自定义加速域名 / CDN（可选）</span>
                <input type="url" value={bed.github.customDomain} placeholder="https://cdn.jsdelivr.net/gh/user/repo@main"
                  onChange={event => patchGithub({ customDomain: event.target.value })} />
              </label>
            </section>}

            {bed.provider === 'custom' && <section className="settings-storage-section settings-bed-card">
              <div className="settings-presets">
                <span>常用预设：</span>
                {Object.entries(customPresets).map(([key, preset]) => (
                  <button type="button" key={key} className="button"
                    onClick={() => { if (customFilled) setPendingPreset(key); else applyPreset(key); }}>
                    {preset.label}
                  </button>
                ))}
              </div>
              {pendingPreset && customPresets[pendingPreset] && <InlineConfirm
                text={`套用「${customPresets[pendingPreset].label}」预设会覆盖现在填写的接口地址、请求头和附加字段`}
                action="覆盖" onCancel={() => setPendingPreset(null)} onConfirm={() => applyPreset(pendingPreset)} />}
              <label className="settings-field">
                <span>上传接口 URL</span>
                <input type="url" value={bed.custom.endpoint} placeholder={endpointHint || 'https://api.example.com/upload'}
                  onChange={event => patchCustom({ endpoint: event.target.value })} />
              </label>
              <div className="settings-field-grid">
                <label className="settings-field">
                  <span>请求方法</span>
                  <select className="block-control" value={bed.custom.method}
                    onChange={event => patchCustom({ method: event.target.value === 'PUT' ? 'PUT' : 'POST' })}>
                    <option value="POST">POST</option>
                    <option value="PUT">PUT</option>
                  </select>
                </label>
                <label className="settings-field">
                  <span>上传格式</span>
                  <select className="block-control" value={bed.custom.uploadMode}
                    onChange={event => patchCustom({ uploadMode: event.target.value as CustomUploadMode })}>
                    <option value="multipart">multipart/form-data</option>
                    <option value="binary">原始二进制 Body</option>
                    <option value="json-base64">JSON Base64</option>
                  </select>
                </label>
                <label className="settings-field">
                  <span>文件字段名（Form / JSON）</span>
                  <input type="text" value={bed.custom.fileField} placeholder="file"
                    onChange={event => patchCustom({ fileField: event.target.value })} />
                </label>
                <label className="settings-field">
                  <span>响应 URL 路径（JSON Path）</span>
                  <input type="text" value={bed.custom.responseUrlPath} placeholder="data.links.url"
                    onChange={event => patchCustom({ responseUrlPath: event.target.value })} />
                </label>
              </div>
              <div className="settings-field-grid">
                <label className="settings-field">
                  <span>自定义请求头（JSON）
                    {!emptyJson(bed.custom.headersJson) && <button type="button" className="text-button settings-reveal"
                      aria-pressed={showHeaders} onClick={event => { event.preventDefault(); setShowHeaders(value => !value); }}>
                      {showHeaders ? <EyeOff size={12} /> : <Eye size={12} />}{showHeaders ? '隐藏' : '显示'}
                    </button>}
                  </span>
                  {/* Request headers usually carry the token, so they are masked like the other secrets. */}
                  <textarea rows={3} spellCheck={false} autoComplete="off" value={bed.custom.headersJson} placeholder='{"Authorization": "Bearer ..."}'
                    className={!showHeaders && !emptyJson(bed.custom.headersJson) ? 'is-masked' : undefined}
                    onChange={event => patchCustom({ headersJson: event.target.value })} />
                </label>
                <label className="settings-field">
                  <span>附加表单 / JSON 字段</span>
                  <textarea rows={3} spellCheck={false} value={bed.custom.extraFieldsJson} placeholder="{}"
                    onChange={event => patchCustom({ extraFieldsJson: event.target.value })} />
                </label>
              </div>
              <label className="settings-field">
                <span>自定义 URL 前缀（可选，当返回相对路径时自动拼接）</span>
                <input type="url" value={bed.custom.urlPrefix} placeholder="https://img.example.com"
                  onChange={event => patchCustom({ urlPrefix: event.target.value })} />
              </label>
            </section>}

            {bed.provider !== 'local' && <div className="settings-backup-actions">
              <button type="button" className="button primary" disabled={testingUpload} onClick={() => void runTestUpload()}>
                {testingUpload ? <LoaderCircle size={14} className="spin" /> : <CloudUpload size={14} />}
                测试上传
              </button>
              <button type="button" className="button" disabled={testingUpload}
                onClick={() => { if (providerFilled) setConfirmReset(true); else resetCurrentProvider(); }}>
                <RotateCcw size={14} />恢复默认
              </button>
            </div>}
            {confirmReset && bed.provider !== 'local' && <InlineConfirm text="恢复默认会清空这个图床已填写的地址和密钥"
              action="清空并恢复" onCancel={() => setConfirmReset(false)} onConfirm={resetCurrentProvider} />}
            {testResult && <p className={'settings-test-result ' + (testResult.ok ? 'is-ok' : 'is-error')} role="status">
              {testResult.text}
            </p>}
          </div>}
          {section === 'storage' && <div className="settings-storage">
            <section className="settings-storage-section">
              <div className="settings-storage-head">
                <strong>当前笔记库{vault?.name ? ` · ${vault.name}` : ''}</strong>
                {onOpenVault && <button type="button" className="text-button" onClick={onOpenVault}>切换文件夹</button>}
              </div>
              <div className="settings-path-row">
                <code title={vaultPathText}>{vaultPathText}</code>
                {stats?.path && !isExample && <>
                  <button type="button" className="button" title="复制路径" onClick={() => {
                    void desktop.copyText(stats.path).then(() => notify?.('已复制笔记库路径'));
                  }}><Copy size={13} />复制</button>
                  {onRevealVault && <button type="button" className="button" onClick={onRevealVault}>
                    <FolderOpen size={13} />{mac ? '在访达打开' : '打开目录'}
                  </button>}
                </>}
              </div>
            </section>

            <section className="settings-storage-section">
              <div className="settings-storage-head">
                <strong>容量与内容统计</strong>
                {loadingStats && <LoaderCircle size={13} className="spin" />}
              </div>
              <div className="settings-stats-grid">
                <div className="settings-stat-card"><span>笔记文档</span><strong>{stats ? stats.notes : '—'}</strong></div>
                <div className="settings-stat-card"><span>文件夹</span><strong>{stats ? stats.folders : '—'}</strong></div>
                <div className="settings-stat-card"><span>图片附件</span><strong>{stats ? stats.images : '—'}</strong></div>
                <div className="settings-stat-card"><span>总占用</span><strong>{stats ? formatBytes(stats.totalBytes) : '—'}</strong></div>
              </div>
              {!!stats?.leftovers && <p className="settings-note-tip">{stats.leftovers} 个无法自动清理的临时文件</p>}
            </section>

            <section className="settings-storage-section">
              <div className="settings-storage-head"><strong>备份与图片整理</strong></div>
              <div className="settings-backup-actions">
                <button type="button" className="button primary" disabled={backingUp || isExample} onClick={() => void runBackup()}>
                  {backingUp ? <LoaderCircle size={14} className="spin" /> : <Archive size={14} />}
                  导出整库 ZIP 备份
                </button>
                <button type="button" className="button" disabled={cleaning || backingUp || isExample || !stats?.orphanImages || !!orphans}
                  onClick={() => void reviewCleanup()}>
                  {cleaning && !orphans ? <LoaderCircle size={14} className="spin" /> : <Trash2 size={14} />}
                  清理未引用图片{stats ? `（${stats.orphanImages}）` : ''}…
                </button>
              </div>
              {orphans && <InlineConfirm text={`把这 ${orphans.length} 张图片移到系统废纸篓？`} action="移到废纸篓" busy={cleaning}
                onCancel={() => setOrphans(null)} onConfirm={() => void runCleanup()}>
                <p className="settings-note-tip">库内笔记和可恢复草稿均未引用这些图片。移走后仍可从废纸篓放回。</p>
                <ul className="settings-confirm-list">
                  {orphans.map(path => <li key={path}><code title={path}>{path}</code></li>)}
                </ul>
              </InlineConfirm>}
              {storageNote && <p className="settings-storage-status" role="status">{storageNote}</p>}
              {backup && backup.skipped > 0 && <details className="settings-skipped">
                <summary>有 {backup.skipped} 项没有包含在备份里</summary>
                <p className="settings-note-tip">隐藏文件和文件夹（以 . 开头）、<code>node_modules</code>、符号链接以及无法读取的项目不会进入备份。</p>
                <ul className="settings-confirm-list">
                  {backup.skippedPaths.map(path => <li key={path}><code title={path}>{path}</code></li>)}
                  {backup.skipped > backup.skippedPaths.length && <li>…以及另外 {backup.skipped - backup.skippedPaths.length} 项</li>}
                </ul>
              </details>}
              <p className="settings-note-tip">
                所有笔记均以标准 <code>.md</code> 保存在上述文件夹中；未配置图床时图片自动归档至库内 <code>assets/</code> 目录，也可随时在「图床」页签中接入外部图床，直接拷贝文件夹、使用 iCloud / Git 或导出 ZIP 即可完整备份。
              </p>
            </section>
            {vault && session && !isExample && <BackupSettings vault={vault} session={session} disabled={!native}
              flush={flush ?? (() => Promise.resolve())} notify={notify} onOpenRestored={onOpenRestored} />}
          </div>}
          {section === 'shortcuts' && shortcutGroups.map(group => <section key={group.name} className="settings-shortcut-group">
            <h3>{group.name}</h3>
            <dl className="settings-shortcuts">
              {group.items.map(([label, keys]) => <div key={label}>
                <dt>{label}</dt>
                <dd><kbd>{keys}</kbd></dd>
              </div>)}
            </dl>
          </section>)}
        </div>
      </div>
    </div>
  </Modal>;
}
