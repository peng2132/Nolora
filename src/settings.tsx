import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import {
  Archive, Check, CloudUpload, Code, Copy, Eye, EyeOff, FilePlus2, FolderOpen, HardDrive, Hash,
  Keyboard, LoaderCircle, Monitor, Moon, Palette as PaletteIcon, PencilLine, RotateCcw, Search, Sun, Trash2,
} from 'lucide-react';
import { desktop, mac, modifier, native } from './desktop';
import { exampleSession } from './examples';
import {
  customPresets, defaultImageBedConfig, previewImageTarget, testImageBedConfig,
  type CustomUploadMode, type ImageBedConfig, type ImageBedProvider,
} from './image-bed';
import { problem, type Vault, type VaultStats } from './types';
import { Modal } from './ui';
import { useSettings } from './use-settings';

export { useSettings };

const widths = [['compact', '窄版'], ['standard', '标准'], ['wide', '宽版']] as const;
const modes = [['light', '浅色', Sun], ['dark', '深色', Moon], ['system', '跟随系统', Monitor]] as const;
const sections = [
  ['appearance', '外观', PaletteIcon],
  ['editor', '编辑', PencilLine],
  ['imageBed', '图床', CloudUpload],
  ['storage', '存储与备份', HardDrive],
  ['shortcuts', '快捷键', Keyboard],
] as const;
const shortcuts = [
  ['搜索笔记', 'K', Search], ['搜索正文', '⇧ F', Hash], ['新建笔记', 'N', FilePlus2], ['保存笔记', 'S', Check],
  ['切换 Markdown 源码', 'E', Code], ['打开设置', ',', PaletteIcon],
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

export function SettingsDialog({ open, onOpenChange, settings, vault, session, onOpenVault, onRevealVault, notify }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: ReturnType<typeof useSettings>;
  vault?: Vault | null;
  session?: string;
  onOpenVault?(): void;
  onRevealVault?(): void;
  notify?(message: string): void;
}) {
  const [section, setSection] = useState<(typeof sections)[number][0]>('appearance');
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

  const isExample = !native || !session || session === exampleSession;
  const bed = settings.imageBed;

  function patchBed(patch: Partial<ImageBedConfig>) {
    setTestResult(null);
    settings.setImageBed(prev => ({ ...prev, ...patch }));
  }

  function patchS3(patch: Partial<ImageBedConfig['s3']>) {
    setTestResult(null);
    settings.setImageBed(prev => ({ ...prev, s3: { ...prev.s3, ...patch } }));
  }

  function patchGithub(patch: Partial<ImageBedConfig['github']>) {
    setTestResult(null);
    settings.setImageBed(prev => ({ ...prev, github: { ...prev.github, ...patch } }));
  }

  function patchCustom(patch: Partial<ImageBedConfig['custom']>) {
    setTestResult(null);
    settings.setImageBed(prev => ({ ...prev, custom: { ...prev.custom, ...patch } }));
  }

  function resetCurrentProvider() {
    const fresh = defaultImageBedConfig();
    setTestResult(null);
    settings.setImageBed(prev => {
      if (prev.provider === 'picgo') return { ...prev, picgo: fresh.picgo };
      if (prev.provider === 's3') return { ...prev, s3: fresh.s3 };
      if (prev.provider === 'github') return { ...prev, github: fresh.github };
      if (prev.provider === 'custom') return { ...prev, custom: fresh.custom };
      return { ...prev, timestampRename: fresh.timestampRename, nameTemplate: fresh.nameTemplate, fallbackToLocal: fresh.fallbackToLocal };
    });
  }

  async function runTestUpload() {
    setTestingUpload(true);
    setTestResult(null);
    try {
      const res = await testImageBedConfig(bed);
      setTestResult({
        ok: true,
        text: `测试上传成功（${res.elapsedMs} ms）：${res.filename} → ${res.url}`,
      });
      notify?.('图床测试上传成功');
    } catch (error) {
      const msg = problem(error).message;
      setTestResult({ ok: false, text: msg });
      notify?.(msg);
    } finally {
      setTestingUpload(false);
    }
  }

  const refreshStats = useCallback(async () => {
    const id = session ?? exampleSession;
    setLoadingStats(true);
    try {
      setStats(await desktop.vaultStats(id));
    } catch (error) {
      setStorageNote(problem(error).message);
    } finally {
      setLoadingStats(false);
    }
  }, [session]);

  useEffect(() => {
    if (!open || section !== 'storage') return;
    setStorageNote('');
    void refreshStats();
  }, [open, section, refreshStats]);

  async function runBackup() {
    if (!session || isExample) {
      setStorageNote('请先打开本地文件夹笔记库后再导出 ZIP 备份');
      return;
    }
    setBackingUp(true);
    setStorageNote('');
    try {
      const result = await desktop.backupVault(session);
      if (result) {
        const msg = `已备份 ${result.files} 个文件（${formatBytes(result.bytes)}）到 ${result.path}`;
        setStorageNote(msg);
        notify?.('已完成笔记库 ZIP 备份');
      }
    } catch (error) {
      const msg = problem(error).message;
      setStorageNote(msg);
      notify?.(msg);
    } finally {
      setBackingUp(false);
    }
  }

  async function runCleanup() {
    if (!session || isExample || !stats?.orphanImages) return;
    setCleaning(true);
    setStorageNote('');
    try {
      const count = await desktop.cleanOrphanImages(session);
      const msg = count ? `已将 ${count} 张未引用图片移到系统废纸篓` : '没有发现未引用的孤立图片';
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
                  onChange={event => { setTestResult(null); settings.setImageBed(prev => ({ ...prev, picgo: { endpoint: event.target.value } })); }} />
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
                  <input type="text" value={bed.s3.accessKeyId} placeholder="输入 AccessKey ID"
                    onChange={event => patchS3({ accessKeyId: event.target.value })} />
                </label>
                <label className="settings-field">
                  <span>SecretAccessKey</span>
                  <div className="settings-secret-input">
                    <input type={showS3Secret ? 'text' : 'password'} value={bed.s3.secretAccessKey} placeholder="输入 SecretAccessKey"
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
                    <input type={showGithubToken ? 'text' : 'password'} value={bed.github.token} placeholder="ghp_... / github_pat_..."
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
                  <button type="button" key={key} className="button" onClick={() => patchCustom(preset.patch)}>
                    {preset.label}
                  </button>
                ))}
              </div>
              <label className="settings-field">
                <span>上传接口 URL</span>
                <input type="url" value={bed.custom.endpoint} placeholder="https://api.example.com/upload"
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
                  <span>自定义请求头（JSON）</span>
                  <textarea rows={3} spellCheck={false} value={bed.custom.headersJson} placeholder='{"Authorization": "Bearer ..."}'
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
              <button type="button" className="button" disabled={testingUpload} onClick={resetCurrentProvider}>
                <RotateCcw size={14} />恢复默认
              </button>
            </div>}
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
            </section>

            <section className="settings-storage-section">
              <div className="settings-storage-head"><strong>备份与图片整理</strong></div>
              <div className="settings-backup-actions">
                <button type="button" className="button primary" disabled={backingUp || isExample} onClick={() => void runBackup()}>
                  {backingUp ? <LoaderCircle size={14} className="spin" /> : <Archive size={14} />}
                  导出整库 ZIP 备份
                </button>
                <button type="button" className="button" disabled={cleaning || isExample || !stats?.orphanImages} onClick={() => void runCleanup()}>
                  {cleaning ? <LoaderCircle size={14} className="spin" /> : <Trash2 size={14} />}
                  清理未引用图片{stats ? `（${stats.orphanImages}）` : ''}
                </button>
              </div>
              {storageNote && <p className="settings-storage-status" role="status">{storageNote}</p>}
              <p className="settings-note-tip">
                所有笔记均以标准 <code>.md</code> 保存在上述文件夹中；未配置图床时图片自动归档至库内 <code>assets/</code> 目录，也可随时在「图床」页签中接入外部图床，直接拷贝文件夹、使用 iCloud / Git 或导出 ZIP 即可完整备份。
              </p>
            </section>
          </div>}
          {section === 'shortcuts' && <dl className="settings-shortcuts">
            {shortcuts.map(([label, key, Icon]) => <div key={key}>
              <dt><Icon />{label}</dt>
              <dd><kbd>{modifier} {key}</kbd></dd>
            </div>)}
          </dl>}
        </div>
      </div>
    </div>
  </Modal>;
}
